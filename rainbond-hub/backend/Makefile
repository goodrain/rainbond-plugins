GO ?= $(shell if [ -x "$$(go env GOPATH)/bin/go1.24.6" ]; then printf '%s/bin/go1.24.6' "$$(go env GOPATH)"; else command -v go; fi)
PLUGIN_NAME ?= rainbond-hub
VERSION ?= dev

.PHONY: build test vet clean check

build:
	$(GO) build -o bin/$(PLUGIN_NAME) ./cmd/plugin

test:
	$(GO) test -v ./...

test-cover:
	$(GO) test -v -cover ./...

vet:
	$(GO) vet ./...

clean:
	rm -rf bin/

docker-build:
	docker build -t $(PLUGIN_NAME):$(VERSION) .

check: vet test build
