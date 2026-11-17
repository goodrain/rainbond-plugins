package webhook

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"strings"
	"time"
)

const (
	defaultMaxBodyBytes int64 = 1 << 20
	defaultMaxEvents          = 100
)

var errTooManyEvents = errors.New("too many events")

// Config controls webhook validation and logging behavior.
type Config struct {
	Logger       *log.Logger
	Token        string
	MaxBodyBytes int64
	MaxEvents    int
	LogRawEvent  bool
}

type handler struct {
	logger       *log.Logger
	token        string
	maxBodyBytes int64
	maxEvents    int
	logRawEvent  bool
}

// NewHandler returns the complete HTTP API for the receiver.
func NewHandler(config Config) http.Handler {
	if config.Logger == nil {
		config.Logger = log.New(os.Stdout, "", 0)
	}
	if config.MaxBodyBytes <= 0 {
		config.MaxBodyBytes = defaultMaxBodyBytes
	}
	if config.MaxEvents <= 0 {
		config.MaxEvents = defaultMaxEvents
	}

	h := &handler{
		logger:       config.Logger,
		token:        config.Token,
		maxBodyBytes: config.MaxBodyBytes,
		maxEvents:    config.MaxEvents,
		logRawEvent:  config.LogRawEvent,
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", h.health)
	mux.HandleFunc("/api/v1/webhooks/nightingale", h.receiveNightingale)
	return mux
}

func (h *handler) health(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Only GET is allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok"})
}

func (h *handler) receiveNightingale(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Only POST is allowed")
		return
	}
	if !h.authorized(r) {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Invalid or missing webhook token")
		return
	}
	if !isJSONContentType(r.Header.Get("Content-Type")) {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type must be application/json")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, h.maxBodyBytes)
	payload, err := readSingleJSONValue(r.Body)
	if err != nil {
		var maxBytesError *http.MaxBytesError
		if errors.As(err, &maxBytesError) {
			writeError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "Request body is too large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid_json", "Request body must contain one valid JSON value")
		return
	}

	events, err := parseEvents(payload, h.maxEvents)
	if err != nil {
		if errors.Is(err, errTooManyEvents) {
			writeError(w, http.StatusUnprocessableEntity, "too_many_events", "Event batch exceeds the configured limit")
			return
		}
		writeError(w, http.StatusUnprocessableEntity, "invalid_event", "Request body is not a valid Nightingale event")
		return
	}

	requestID := newRequestID()
	for index, parsed := range events {
		h.logEvent(requestID, index, parsed)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"accepted":   len(events),
			"request_id": requestID,
		},
	})
}

func (h *handler) authorized(r *http.Request) bool {
	if h.token == "" {
		return true
	}
	provided := r.Header.Get("X-Webhook-Token")
	if provided == "" {
		provided = r.URL.Query().Get("token")
	}
	expectedHash := sha256.Sum256([]byte(h.token))
	providedHash := sha256.Sum256([]byte(provided))
	return subtle.ConstantTimeCompare(expectedHash[:], providedHash[:]) == 1
}

func (h *handler) logEvent(requestID string, index int, parsed parsedEvent) {
	event := parsed.Event
	entry := map[string]any{
		"timestamp":          time.Now().UTC().Format(time.RFC3339Nano),
		"level":              "info",
		"message":            "nightingale webhook received",
		"request_id":         requestID,
		"event_index":        index,
		"event_id":           event.ID,
		"event_status":       eventStatus(event.IsRecovered),
		"cate":               event.Cate,
		"datasource_id":      event.DatasourceID,
		"group_id":           event.GroupID,
		"group_name":         event.GroupName,
		"rule_id":            event.RuleID,
		"rule_name":          event.RuleName,
		"rule_prod":          event.RuleProd,
		"severity":           event.Severity,
		"prom_for_duration":  event.PromForDuration,
		"prom_eval_interval": event.PromEvalInterval,
		"prom_ql":            event.PromQL,
		"target_ident":       event.TargetIdent,
		"target_note":        event.TargetNote,
		"trigger_time":       event.TriggerTime,
		"trigger_value":      event.TriggerValue,
		"tags_map":           event.TagsMap,
		"annotations":        event.Annotations,
		"is_recovered":       event.IsRecovered,
	}
	if h.logRawEvent {
		entry["raw_event"] = parsed.Raw
	}

	encoded, err := json.Marshal(entry)
	if err != nil {
		h.logger.Printf(`{"level":"error","message":"failed to encode webhook log","request_id":%q}`, requestID)
		return
	}
	h.logger.Print(string(encoded))
}

func readSingleJSONValue(body io.Reader) ([]byte, error) {
	decoder := json.NewDecoder(body)
	decoder.UseNumber()
	var payload json.RawMessage
	if err := decoder.Decode(&payload); err != nil {
		return nil, err
	}

	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		if err == nil {
			return nil, errors.New("multiple JSON values")
		}
		return nil, err
	}
	return payload, nil
}

func isJSONContentType(value string) bool {
	mediaType, _, err := mime.ParseMediaType(value)
	if err != nil {
		return false
	}
	return mediaType == "application/json" || strings.HasSuffix(mediaType, "+json")
}

func eventStatus(recovered bool) string {
	if recovered {
		return "recovered"
	}
	return "triggered"
}

func newRequestID() string {
	buffer := make([]byte, 12)
	if _, err := rand.Read(buffer); err == nil {
		return hex.EncodeToString(buffer)
	}
	return fmt.Sprintf("fallback-%d", time.Now().UnixNano())
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]any{
			"code":    code,
			"message": message,
		},
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		return
	}
}
