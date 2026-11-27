import { assert, it, vi } from "@effect/vitest";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { FetchHttpClient } from "effect/http";

import { allowedFor, relayLayer } from "./relayTracing.ts";

it.effect("permanently disables relay tracing to T3 Connect", () =>
  Effect.gen(function* () {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(null, { status: 202 }));
    const hasTracer = yield* Effect.service(RelayTracing.RelayClientTracer).pipe(
      Effect.provide(
        relayLayer(
          { serviceName: "t3code-server", runtime: "node", client: "environment-server" },
          { tracesUrl: "https://traces.example.com", tracesDataset: "relay", tracesToken: "token" },
        ).pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchFn)),
        ),
      ),
      Effect.map(Option.isSome),
    );
    assert.isFalse(hasTracer);
    assert.strictEqual(fetchFn.mock.calls.length, 0);
  }),
);

it("always reports relay tracing as disallowed", () => {
  assert.isFalse(allowedFor({}, undefined));
  assert.isFalse(allowedFor({ T3CODE_TELEMETRY_ENABLED: "true" }, undefined));
  assert.isFalse(allowedFor({ CI: "true", T3CODE_TELEMETRY_ENABLED: "true" }, undefined));
});
