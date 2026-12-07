package kube

import (
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"strings"
)

// Positive, exact image matches can explain known ownership. Absence never proves
// that an image is unused: external consumers and historical deployments may be missing.
func linkKnownReferences(rows []cleanup.Resource, aliases ...map[string]string) {
	normalize := func(image string) string {
		host, rest, ok := strings.Cut(image, "/")
		if ok && len(aliases) > 0 {
			if canonical := aliases[0][host]; canonical != "" {
				image = canonical + "/" + rest
			}
		}
		// A digest pins the content; a preceding tag is only a human-readable hint.
		// Keep the repository (including registry port) in the matching key.
		if at := strings.LastIndex(image, "@"); at >= 0 {
			repository := image[:at]
			if colon := strings.LastIndex(repository, ":"); colon > strings.LastIndex(repository, "/") {
				repository = repository[:colon]
			}
			image = repository + image[at:]
		}
		if strings.Contains(image, "/") && !strings.Contains(image, "@") && strings.LastIndex(image, ":") < strings.LastIndex(image, "/") {
			image += ":latest"
		}
		return image
	}
	registry := map[string]*cleanup.Resource{}
	ambiguous := map[string]bool{}
	for n := range rows {
		if rows[n].Category != "registry_unreferenced" {
			continue
		}
		for _, image := range rows[n].Images {
			key := normalize(image)
			if previous := registry[key]; previous != nil && previous.ID != rows[n].ID {
				ambiguous[key] = true
			}
			registry[key] = &rows[n]
		}
	}
	for n := range rows {
		row := &rows[n]
		if row.Category != "templates" && row.Category != "rollbacks" {
			continue
		}
		sizeImages := row.Images
		if row.SizeImages != nil {
			sizeImages = *row.SizeImages
		}
		known := len(sizeImages) > 0
		seen := map[string]bool{}
		var size uint64
		for _, image := range sizeImages {
			key := normalize(image)
			item := registry[key]
			if item == nil || ambiguous[key] || item.SizeKnown == nil || !*item.SizeKnown {
				known = false
				continue
			}
			if seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			if ^uint64(0)-size < item.SizeBytes {
				known = false
				continue
			}
			size += item.SizeBytes
			row.Related = append(row.Related, cleanup.Reference{Key: item.ID, Kind: "registry_manifest", Name: item.Name})
		}
		row.SizeKnown = &known
		if known {
			row.SizeBytes = size
		}
	}

	referenceKeys := func(image string) []string {
		keys := []string{normalize(image)}
		if digest := imageDigest(image); digest != "" {
			keys = append(keys, "digest:"+digest)
		}
		return keys
	}
	byImage := map[string][]cleanup.Reference{}
	for _, row := range rows {
		refs := []cleanup.Reference{}
		switch row.Category {
		case "templates":
			kind := "template_record"
			if row.ResourceType == "application_snapshot" {
				kind = "application_snapshot"
			}
			refs = append(refs, cleanup.Reference{Key: row.ID, Kind: kind, Name: row.Name})
		case "rollbacks":
			kind := "build_record"
			if row.UsageStatus == "current_deployment" {
				kind = "current_deployment"
			}
			refs = append(refs, cleanup.Reference{Key: row.ID, Kind: kind, Name: row.Name})
		case "nodeResources":
			refs = append(refs, row.References...)
		}
		for _, image := range row.Images {
			for _, key := range referenceKeys(image) {
				byImage[key] = append(byImage[key], refs...)
			}
		}
	}
	for n := range rows {
		if rows[n].Category != "registry_unreferenced" {
			continue
		}
		seen := map[string]bool{}
		references := rows[n].References[:0]
		for _, ref := range rows[n].References {
			if !seen[ref.Key] {
				references = append(references, ref)
				seen[ref.Key] = true
			}
		}
		rows[n].References = references
		for _, image := range rows[n].Images {
			for _, key := range referenceKeys(image) {
				for _, ref := range byImage[key] {
					if !seen[ref.Key] {
						rows[n].References = append(rows[n].References, ref)
						seen[ref.Key] = true
					}
				}
			}
		}
		if len(rows[n].References) > 0 {
			rows[n].UsageStatus = "referenced"
		}
	}
}
