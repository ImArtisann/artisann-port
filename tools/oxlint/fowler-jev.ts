import { createJevPlugin } from "oxlint-plugin-jev";
import {
    martinFowlerJevOptions,
    martinFowlerJevPluginName,
    martinFowlerJevRules,
} from "./anti-slop/martinfowler/jev-rules.ts";

export default createJevPlugin({
    ...martinFowlerJevOptions,
    name: martinFowlerJevPluginName,
    ci: "fail",
    // Each callback counts once per function rule, in addition to the whole-file questions.
    maxMatchesPerFile: 512,
    maxSnippetChars: 48_000,
    rules: martinFowlerJevRules.map((rule) => {
        // Review the caller and schema too: a callback on its own loses contextual typing.
        if (rule.id === "primitive-obsession") {
            return {
                ...rule,
                target: "file" as const,
                question:
                    "Can you identify a specific function in this file and a concrete invalid " +
                    "domain value or argument swap it accepts because its type is an unconstrained " +
                    "primitive? Check the parameter declaration and actual data flow, including " +
                    "validation, literal unions, brands, and inferred callback types. A yes needs " +
                    "both the offending declaration and a failing example a domain type would " +
                    "prevent. A literal comparison, display text, index, or required external " +
                    "signature alone is not evidence.",
                location: {
                    question: "Select the declaration that permits the invalid value or swap.",
                    cutoff: 0.7,
                },
            };
        }

        if (rule.id === "lazy-element") {
            return {
                ...rule,
                question:
                    "Is there a specific redundant private declaration in this file whose " +
                    "definition can be substituted directly at its uses with equal clarity? " +
                    "For a yes, identify the declaration and its references and verify that " +
                    "inlining preserves types, evaluation count, scope and reference identity. " +
                    "Check for exported API, domain meaning, shared computations, named formulas, " +
                    "dependency injection seams and callback identity before deciding.",
            };
        }

        return rule;
    }),
});
