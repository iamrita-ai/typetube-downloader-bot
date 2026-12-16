.DEFAULT_GOAL := help
PY := python3

help: ## show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

install: ## install runtime + dev dependencies
	$(PY) -m pip install -r requirements-dev.txt

dev: ## run in polling mode (no public URL needed)
	MODE=polling $(PY) -m app

webhook: ## run in webhook mode (needs PUBLIC_BASE_URL)
	$(PY) -m app

test: ## run the test suite
	$(PY) -m pytest

lint: ## ruff check
	ruff check .

fmt: ## ruff autofix + format
	ruff check --fix . && ruff format .

bridge: ## install the Node engine dependencies (needs Node.js 18+)
	cd bridge/typetube_node && npm install --omit=dev

assets: ## regenerate the ETA spinner GIFs
	$(PY) scripts/generate_assets.py

docker: ## build the production image
	docker build -t typetube-downloader-bot .

docker-run: ## run the image with your .env
	docker run --rm -p 8080:8080 --env-file .env typetube-downloader-bot

clean: ## remove caches and temp files
	rm -rf .pytest_cache .ruff_cache .mypy_cache **/__pycache__

.PHONY: help install dev webhook test lint fmt bridge assets docker docker-run clean
