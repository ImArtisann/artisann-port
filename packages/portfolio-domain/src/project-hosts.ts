import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

/**
 * Canonical public DNS hostname, never an address literal or local/internal
 * name: lowercase labels whose last one starts with a letter and is not a
 * reserved or special-use suffix.
 */
export const PublicDnsHostname = Schema.String.check(
    Schema.isMaxLength(253),
    Schema.isPattern(
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?!(?:localhost|local|localdomain|internal|lan|home|corp|onion|test|invalid|example|arpa)$)[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u,
    ),
    // The URL parser is the authority on what a browser will treat as this exact host.
    Schema.makeFilter<string>((host) => URL.parse(`https://${host}`)?.hostname === host, {
        identifier: "Presence.PublicDnsHostname",
    }),
).pipe(Schema.brand("PublicDnsHostname"));

export type PublicDnsHostname = typeof PublicDnsHostname.Type;

export const isPublicDnsHostname = Schema.is(PublicDnsHostname);

/**
 * Discord's optional multiline field: one host per line, trimmed, lowercased
 * and deduplicated. Blank input explicitly clears approval.
 */
const OgImageHostsFromText = Schema.String.pipe(
    Schema.decodeTo(
        Schema.Array(PublicDnsHostname).check(Schema.isMaxLength(8)),
        SchemaTransformation.transform<ReadonlyArray<string>, string>({
            decode: (text) =>
                Arr.dedupe(
                    text
                        .split(/\r?\n/u)
                        .map((line) => line.trim().toLowerCase())
                        .filter((host) => host !== ""),
                ),
            encode: (hosts) => hosts.join("\n"),
        }),
    ),
);

export const parseOgImageHosts = Schema.decodeOption(OgImageHostsFromText);
