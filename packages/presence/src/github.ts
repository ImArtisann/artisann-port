import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ContributionCalendar, GithubSnapshot } from "./github-schema.ts";
import type { PresenceKvBinding } from "./store.ts";
import { ApiUnavailable } from "./api-errors.ts";

const CACHE_KEY = "github-contributions";

const MAX_AGE_MS = 2 * 60 * 60 * 1000;

const SnapshotDocument = Schema.fromJsonString(GithubSnapshot);

const decodeDocument = Schema.decodeUnknownEffect(SnapshotDocument);

const encodeDocument = Schema.encodeEffect(SnapshotDocument);

export const GITHUB_QUERY = `query Contributions($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar {
        totalContributions
        weeks {
          firstDay
          contributionDays { date weekday contributionCount contributionLevel }
        }
      }
    }
  }
}`;

const GraphqlResponse = Schema.Struct({
    data: Schema.optionalKey(
        Schema.NullOr(
            Schema.Struct({
                user: Schema.NullOr(
                    Schema.Struct({
                        contributionsCollection: Schema.Struct({
                            contributionCalendar: ContributionCalendar,
                        }),
                    }),
                ),
            }),
        ),
    ),
    errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
});

class GithubError extends Schema.TaggedError<GithubError, { readonly brand: unique symbol }>()(
    "GithubError",
    {
        message: Schema.String,
    },
) {}

export const readGithub = Effect.fn("Github.read")(function* (namespace: PresenceKvBinding) {
    const document = yield* Effect.tryPromise({
        try: () => namespace.get(CACHE_KEY),
        catch: () => new GithubError({ message: "Could not read cached GitHub contributions" }),
    });

    if (Option.isNone(document)) return Option.none();
    const snapshot = yield* decodeDocument(document.value);
    const now = yield* Clock.currentTimeMillis;

    return Option.some({
        year: snapshot.year,
        calendar: snapshot.calendar,
        updatedAt: snapshot.updatedAt,
        stale: now - Date.parse(snapshot.updatedAt) > MAX_AGE_MS,
    } satisfies GithubSnapshot);
});

export class GithubBinding extends Context.Service<GithubBinding, PresenceKvBinding>()(
    "Github.Binding",
) {}

/** Read the cached calendar without exposing persistence or decoder failures. */
export class GithubService extends Context.Service<
    GithubService,
    { readonly get: Effect.Effect<GithubSnapshot, ApiUnavailable> }
>()("Github.Service", {
    make: Effect.gen(function* () {
        const namespace = yield* GithubBinding;

        const get = readGithub(namespace).pipe(
            Effect.tapError((error) => Effect.logWarning("GithubService.get failed", error._tag)),
            Effect.mapError(() => new ApiUnavailable({ operation: "github.get" })),
            Effect.flatMap(
                Option.match({
                    onNone: () => Effect.fail(new ApiUnavailable({ operation: "github.get" })),
                    onSome: Effect.succeed,
                }),
            ),
            Effect.withSpan("GithubService.get"),
        );

        return { get };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

export const GithubLive = GithubService.layer;

/** GraphQL errors never replace the last successfully cached calendar. */
export const refreshGithub = Effect.fn("Github.refresh")(function* (
    namespace: PresenceKvBinding,
    token: Redacted.Redacted<string>,
) {
    const now = yield* DateTime.now;
    const year = DateTime.getPartUtc(now, "year");

    const request = HttpClientRequest.post("https://api.github.com/graphql", {
        headers: {
            authorization: `Bearer ${Redacted.value(token)}`,
            "user-agent": "artisann-portfolio",
            accept: "application/vnd.github+json",
        },
    }).pipe(
        HttpClientRequest.bodyJsonUnsafe({
            query: GITHUB_QUERY,
            variables: {
                login: "ImArtisann",
                from: `${year}-01-01T00:00:00Z`,
                to: `${year}-12-31T23:59:59Z`,
            },
        }),
    );

    const result = yield* HttpClient.execute(request).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(GraphqlResponse)),
        Effect.timeout("20 seconds"),
        // Do not put the authenticated request or its headers in platform error logs.
        Effect.tapError((error) => Effect.logWarning("Github.refresh failed", error._tag)),
        Effect.mapError(() => new GithubError({ message: "GitHub GraphQL request failed" })),
    );

    if (result.errors?.length || !result.data?.user) {
        return yield* new GithubError({
            message: "GitHub GraphQL did not return a contribution calendar",
        });
    }

    const snapshot: GithubSnapshot = {
        year,
        calendar: result.data.user.contributionsCollection.contributionCalendar,
        updatedAt: DateTime.formatIso(now),
        stale: false,
    };

    const document = yield* encodeDocument(snapshot);
    yield* Effect.tryPromise({
        try: () => namespace.put(CACHE_KEY, document),
        catch: () => new GithubError({ message: "Could not save GitHub contributions" }),
    });

    return snapshot;
});
