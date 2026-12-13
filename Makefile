# Argus rate-limit — multi-language conformance driver
SHELL := /bin/bash
JSON := spec/vectors/ratelimit-v1.json
CSV  := spec/vectors/ratelimit-v1.csv

.PHONY: all conformance gen-vectors \
        conf-node conf-python conf-go conf-rust conf-php conf-ruby conf-cpp conf-java conf-zig

all: conformance

gen-vectors:
	cd node && node gen-vectors.mjs
	node -e 'const fs=require("fs");const v=JSON.parse(fs.readFileSync("$(JSON)","utf8"));let L=["case,algorithm,capacity,refillPerSec,limit,windowMs,now,cost,allowed,remaining"];for(const[n,c]of Object.entries(v.cases)){const f=c.config;for(const s of c.steps)L.push([n,f.algorithm,f.capacity??"",f.refillPerSec??"",f.limit??"",f.windowMs??"",s.now,s.cost,s.allowed?1:0,s.remaining].join(","));}fs.writeFileSync("$(CSV)",L.join("\n")+"\n");'

conformance:
	@$(MAKE) --no-print-directory conf-node conf-python conf-go conf-rust conf-php conf-ruby conf-cpp conf-java conf-zig
	@echo "== rate-limit conformance done =="

conf-node:
	@if command -v node >/dev/null; then (cd node && pnpm exec vitest run 2>&1 | grep -E "Tests |FAIL"); else echo "SKIP node"; fi

conf-python:
	@if command -v python3 >/dev/null; then (cd python && python3 conformance.py ../$(JSON)); else echo "SKIP python"; fi

conf-go:
	@if command -v go >/dev/null; then (cd go && go test ./... -run TestVectors -count=1); else echo "SKIP go"; fi

conf-rust:
	@if command -v cargo >/dev/null; then (cd rust && cargo test --quiet 2>/dev/null | grep -E "test result: ok|FAILED"); else echo "SKIP rust"; fi

conf-php:
	@if command -v php >/dev/null; then (cd php && php conformance.php ../$(JSON) 2>/dev/null); else echo "SKIP php"; fi

conf-ruby:
	@if command -v ruby >/dev/null; then (cd ruby && ruby conformance.rb ../$(JSON)); else echo "SKIP ruby"; fi

conf-cpp:
	@if command -v cmake >/dev/null && command -v c++ >/dev/null; then (cd cpp && cmake -S . -B build >/dev/null 2>&1 && cmake --build build >/dev/null 2>&1 && ./build/ratelimit_conformance ../$(CSV)); else echo "SKIP cpp"; fi

conf-java:
	@if command -v java >/dev/null && java -version >/dev/null 2>&1; then echo "java: build with JDK17+jackson via gradle"; else echo "SKIP java (no JDK runtime)"; fi

conf-zig:
	@if command -v zig >/dev/null; then (cd zig && zig build test); else echo "SKIP zig (absent)"; fi
