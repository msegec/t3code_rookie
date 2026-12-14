import { assert, it } from "@effect/vitest";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Analytics from "./AnalyticsService.ts";
import * as Relay from "../cloud/relayTracing.ts";

it.effect("fleet analytics needs no identity or network and refuses feedback delivery", () =>
  Effect.gen(function* () {
    const analytics = yield* Analytics.AnalyticsService;
    assert.strictEqual((yield* analytics.status).effectiveTier, "off");
    assert.isTrue(yield* Effect.isFailure(analytics.setTier({ tier: "full" })));
    assert.strictEqual((yield* analytics.status).effectiveTier, "off");
    assert.isFalse(yield* analytics.record("server.boot.heartbeat"));
    assert.isFalse(yield* analytics.record("agent.feedback", {}));
    yield* analytics.recordOwners([], "client");
    yield* analytics.flush;
  }).pipe(Effect.provide(Analytics.layer)),
);

it.effect("fleet relay clients have no exporter", () =>
  Effect.gen(function* () {
    for (const layer of [Relay.layerHeadlessRelayClient, Relay.layerServerRelayBroker]) {
      const tracer = yield* Effect.service(RelayTracing.RelayClientTracer).pipe(
        Effect.provide(layer),
      );
      assert.isTrue(Option.isNone(tracer));
    }
  }),
);
