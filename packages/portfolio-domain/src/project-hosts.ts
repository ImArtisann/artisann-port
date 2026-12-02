import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

/**
 * Syntactically a public DNS name: lowercase labels whose last one starts with
 * a letter and is not a reserved or special-use suffix, never an address literal.
 */
const PublicDnsName = Schema.String.check(
    Schema.isMaxLength(253),
    Schema.isPattern(
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?!(?:localhost|local|localdomain|internal|lan|home|corp|onion|test|invalid|example|arpa)$)[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u,
    ),
).pipe(Schema.brand("PublicDnsName"));

type PublicDnsName = typeof PublicDnsName.Type;

/**
 * The URL parser is the authority on what a browser treats as this exact host;
 * it rejects `xn--` labels that are not valid punycode.
 */
function isCanonicalUrlHost(name: PublicDnsName): boolean {
    return URL.parse(`https://${name}`)?.hostname === name;
}

/** Canonical public DNS hostname, never an address literal or local/internal name. */
export const PublicDnsHostname = PublicDnsName.check(
    Schema.makeFilter(isCanonicalUrlHost, { identifier: "Presence.PublicDnsHostname" }),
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
