package objectstore

import (
	"context"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/awserr"
	"github.com/aws/aws-sdk-go/aws/request"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// VerifyResource reads only the saved version/upload identity, never the latest
// object under the same key. A generic HTTP 404 is not evidence of absence.
func (c *Collector) VerifyResource(ctx context.Context, resource cleanup.Resource) cleanup.ResourceVerification {
	result := cleanup.ResourceVerification{ResourceID: resource.ID, State: "unknown", ErrorCode: "VERIFICATION_UNAVAILABLE"}
	if !c.validTarget(resource) {
		return result
	}
	l := resource.Locator
	noCache := func(req *request.Request) { req.HTTPRequest.Header.Set("Cache-Control", "no-cache") }
	var err error
	absentCode := "NoSuchUpload"
	if l.Kind == "multipart" {
		var out *s3.ListPartsOutput
		out, err = c.client.ListPartsWithContext(ctx, &s3.ListPartsInput{Bucket: aws.String(l.Bucket), Key: aws.String(l.Key), UploadId: aws.String(l.UploadID), MaxParts: aws.Int64(1)}, noCache)
		if err == nil && aws.StringValue(out.Bucket) == l.Bucket && aws.StringValue(out.Key) == l.Key && aws.StringValue(out.UploadId) == l.UploadID && out.IsTruncated != nil {
			result.State = "present"
			result.ErrorCode = ""
		}
	} else {
		absentCode = "NoSuchVersion"
		var out *s3.HeadObjectOutput
		out, err = c.client.HeadObjectWithContext(ctx, &s3.HeadObjectInput{Bucket: aws.String(l.Bucket), Key: aws.String(l.Key), VersionId: aws.String(l.VersionID)}, noCache)
		if err == nil && aws.StringValue(out.VersionId) == l.VersionID && !aws.BoolValue(out.DeleteMarker) && out.ContentLength != nil && *out.ContentLength >= 0 {
			result.State = "present"
			result.ErrorCode = ""
		}
		// HEAD errors omit the structured S3 code. A bounded GET obtains that code;
		// it does not download the full object when an ambiguous HEAD 404 is returned.
		if failure, ok := err.(awserr.RequestFailure); ok && failure.StatusCode() == 404 {
			var object *s3.GetObjectOutput
			object, err = c.client.GetObjectWithContext(ctx, &s3.GetObjectInput{Bucket: aws.String(l.Bucket), Key: aws.String(l.Key), VersionId: aws.String(l.VersionID), Range: aws.String("bytes=0-0")}, noCache)
			if object != nil && object.Body != nil {
				object.Body.Close()
			}
		}
	}
	if failure, ok := err.(awserr.RequestFailure); ok {
		if failure.StatusCode() == 401 || failure.StatusCode() == 403 {
			result.ErrorCode = "VERIFICATION_AUTHORIZATION_DENIED"
		}
		if failure.StatusCode() == 404 && failure.Code() == absentCode {
			result.State = "absent"
			result.ErrorCode = ""
		}
	}
	if ctx.Err() != nil {
		result.State = "unknown"
		result.ErrorCode = "VERIFICATION_TIMEOUT"
	}
	return result
}
