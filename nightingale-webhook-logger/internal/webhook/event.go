package webhook

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
)

var errInvalidEvent = errors.New("invalid nightingale event")

// Event contains the Nightingale fields that are most useful when inspecting a
// webhook delivery. Unknown fields are retained separately for optional raw
// logging so the receiver stays compatible with different Nightingale versions.
type Event struct {
	ID               int64          `json:"id"`
	Cate             string         `json:"cate"`
	DatasourceID     int64          `json:"datasource_id"`
	GroupID          int64          `json:"group_id"`
	GroupName        string         `json:"group_name"`
	Hash             string         `json:"hash"`
	RuleID           int64          `json:"rule_id"`
	RuleName         string         `json:"rule_name"`
	RuleProd         string         `json:"rule_prod"`
	Severity         int            `json:"severity"`
	PromForDuration  int            `json:"prom_for_duration"`
	PromEvalInterval int            `json:"prom_eval_interval"`
	PromQL           string         `json:"prom_ql"`
	TargetIdent      string         `json:"target_ident"`
	TargetNote       string         `json:"target_note"`
	TriggerTime      int64          `json:"trigger_time"`
	TriggerValue     any            `json:"trigger_value"`
	TagsMap          map[string]any `json:"tags_map"`
	Annotations      map[string]any `json:"annotations"`
	IsRecovered      bool           `json:"is_recovered"`
}

type parsedEvent struct {
	Event Event
	Raw   map[string]any
}

func parseEvents(payload []byte, maxEvents int) ([]parsedEvent, error) {
	payload = bytes.TrimSpace(payload)
	if len(payload) == 0 {
		return nil, fmt.Errorf("%w: empty body", errInvalidEvent)
	}

	var rawEvents []json.RawMessage
	switch payload[0] {
	case '{':
		rawEvents = []json.RawMessage{json.RawMessage(payload)}
	case '[':
		if err := decodeJSONData(payload, &rawEvents); err != nil {
			return nil, err
		}
	default:
		return nil, fmt.Errorf("%w: payload must be an object or array", errInvalidEvent)
	}

	if len(rawEvents) == 0 {
		return nil, fmt.Errorf("%w: event array is empty", errInvalidEvent)
	}
	if len(rawEvents) > maxEvents {
		return nil, errTooManyEvents
	}

	events := make([]parsedEvent, 0, len(rawEvents))
	for index, raw := range rawEvents {
		var event Event
		if err := decodeJSONData(raw, &event); err != nil {
			return nil, fmt.Errorf("%w: event %d is not an object", errInvalidEvent, index)
		}
		if event.RuleID == 0 && event.RuleName == "" {
			return nil, fmt.Errorf("%w: event %d has no rule identity", errInvalidEvent, index)
		}

		var rawFields map[string]any
		if err := decodeJSONData(raw, &rawFields); err != nil || rawFields == nil {
			return nil, fmt.Errorf("%w: event %d is not an object", errInvalidEvent, index)
		}
		events = append(events, parsedEvent{Event: event, Raw: rawFields})
	}

	return events, nil
}

func decodeJSONData(data []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	return nil
}
