PLUGIN_NAME ?= rainbond-enterprise-base
VERSION ?= dev
YARN ?= yarn

.PHONY: install frontend embed build check docker-build

install:
	$(YARN) --cwd ui install --frozen-lockfile

frontend:
	$(YARN) --cwd ui build

embed: frontend
	cp ui/dist/main.js backend/cmd/plugin/static/main.js

build: embed
	$(MAKE) -C backend build PLUGIN_NAME=$(PLUGIN_NAME)

check: embed
	$(MAKE) -C backend check PLUGIN_NAME=$(PLUGIN_NAME)

docker-build:
	docker build --build-arg VERSION=$(VERSION) -t $(PLUGIN_NAME):$(VERSION) .
