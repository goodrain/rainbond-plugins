PLUGIN_NAME ?= rainbond-security-center
VERSION ?= dev
GO ?= go

.PHONY: build test vet clean check

build:
	$(GO) build -o bin/$(PLUGIN_NAME) ./cmd/plugin

# Build with public key embedded (for production)
build-with-key:
	$(GO) build -ldflags "-s -w -X main.DefaultPublicKeyPEM=$$(cat keys/public.pem)" \
		-o bin/$(PLUGIN_NAME) ./cmd/plugin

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
