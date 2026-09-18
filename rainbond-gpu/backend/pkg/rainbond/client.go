package rainbond

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const maxResponseBodyBytes int64 = 1 << 20

type Client struct {
	baseURL    string
	httpClient *http.Client
}

type ComponentMetadata struct {
	ServiceID       string
	ComponentName   string
	ApplicationName string
}

type componentDetailBean struct {
	Service struct {
		ServiceID    string `json:"service_id"`
		ServiceCName string `json:"service_cname"`
		GroupName    string `json:"group_name"`
	} `json:"service"`
}

type componentDetailResponse struct {
	Code int                 `json:"code"`
	Bean componentDetailBean `json:"bean"`
	Data struct {
		Bean componentDetailBean `json:"bean"`
	} `json:"data"`
}

type teamMetadata struct {
	TeamID    string `json:"team_id"`
	TeamName  string `json:"team_name"`
	TeamAlias string `json:"team_alias"`
	Namespace string `json:"namespace"`
}

type userDetailsResponse struct {
	Code int `json:"code"`
	Bean struct {
		Teams []teamMetadata `json:"teams"`
	} `json:"bean"`
	Data struct {
		Bean struct {
			Teams []teamMetadata `json:"teams"`
		} `json:"bean"`
	} `json:"data"`
}

func NewClient(baseURL string) *Client {
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		httpClient: &http.Client{
			Timeout: 5 * time.Second,
		},
	}
}

// GetComponentMetadata queries the Rainbond Console component detail API.
// authorization must be the original user GRJWT forwarded by Console, not the
// region token used to proxy the plugin backend request.
func (c *Client) GetComponentMetadata(
	ctx context.Context,
	authorization, regionName, teamName, serviceAlias string,
) (*ComponentMetadata, error) {
	if c == nil || c.baseURL == "" {
		return nil, fmt.Errorf("Rainbond Console URL is required")
	}
	if authorization == "" {
		return nil, fmt.Errorf("original user authorization is required")
	}
	if regionName == "" || teamName == "" || serviceAlias == "" {
		return nil, fmt.Errorf("region name, team name and service alias are required")
	}

	endpoint := fmt.Sprintf(
		"%s/console/teams/%s/apps/%s/detail?region_name=%s",
		c.baseURL,
		url.PathEscape(teamName),
		url.PathEscape(serviceAlias),
		url.QueryEscape(regionName),
	)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("create Rainbond metadata request: %w", err)
	}
	request.Header.Set("Authorization", authorization)

	response, err := c.httpClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("query Rainbond component metadata: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, maxResponseBodyBytes))
		return nil, fmt.Errorf("Rainbond component metadata returned status %d", response.StatusCode)
	}

	var body componentDetailResponse
	decoder := json.NewDecoder(io.LimitReader(response.Body, maxResponseBodyBytes))
	if err := decoder.Decode(&body); err != nil {
		return nil, fmt.Errorf("decode Rainbond component metadata: %w", err)
	}
	if body.Code != 0 && body.Code != http.StatusOK {
		return nil, fmt.Errorf("Rainbond component metadata returned code %d", body.Code)
	}
	service := body.Bean.Service
	if service.ServiceID == "" {
		service = body.Data.Bean.Service
	}
	if service.ServiceID == "" || service.ServiceCName == "" {
		return nil, fmt.Errorf("Rainbond component metadata response is incomplete")
	}

	return &ComponentMetadata{
		ServiceID:       service.ServiceID,
		ComponentName:   service.ServiceCName,
		ApplicationName: service.GroupName,
	}, nil
}

// GetTeamAliases returns display names keyed by the stable and Kubernetes
// identities that may be present on a Rainbond-created Pod.
func (c *Client) GetTeamAliases(
	ctx context.Context,
	authorization string,
) (map[string]string, error) {
	if c == nil || c.baseURL == "" {
		return nil, fmt.Errorf("Rainbond Console URL is required")
	}
	if authorization == "" {
		return nil, fmt.Errorf("original user authorization is required")
	}

	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodGet,
		c.baseURL+"/console/users/details",
		nil,
	)
	if err != nil {
		return nil, fmt.Errorf("create Rainbond team metadata request: %w", err)
	}
	request.Header.Set("Authorization", authorization)

	response, err := c.httpClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("query Rainbond team metadata: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, maxResponseBodyBytes))
		return nil, fmt.Errorf("Rainbond team metadata returned status %d", response.StatusCode)
	}

	var body userDetailsResponse
	decoder := json.NewDecoder(io.LimitReader(response.Body, maxResponseBodyBytes))
	if err := decoder.Decode(&body); err != nil {
		return nil, fmt.Errorf("decode Rainbond team metadata: %w", err)
	}
	if body.Code != 0 && body.Code != http.StatusOK {
		return nil, fmt.Errorf("Rainbond team metadata returned code %d", body.Code)
	}

	teams := body.Bean.Teams
	if len(teams) == 0 {
		teams = body.Data.Bean.Teams
	}
	aliases := make(map[string]string)
	for _, team := range teams {
		if team.TeamAlias == "" {
			continue
		}
		for _, identity := range []string{team.TeamID, team.TeamName, team.Namespace} {
			if identity != "" {
				aliases[identity] = team.TeamAlias
			}
		}
	}
	return aliases, nil
}
