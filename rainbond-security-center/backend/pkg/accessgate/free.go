package accessgate

// Gate controls whether plugin endpoints are accessible.
type Gate interface {
	Allowed() bool
	Message() string
}

// FreeGate always allows access.
type FreeGate struct{}

// NewFree creates a gate for the free edition.
func NewFree() *FreeGate {
	return &FreeGate{}
}

// Allowed reports whether the request should pass through.
func (g *FreeGate) Allowed() bool {
	return true
}

// Message returns the current gate message.
func (g *FreeGate) Message() string {
	return "ok"
}
