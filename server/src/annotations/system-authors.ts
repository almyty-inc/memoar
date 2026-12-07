import type { AnnotationAuthor } from "../../libs/canonical/src/generated.js";

/** What a write by the server itself is attributed to: distillation reads a session and leaves notes. */
export const DISTILLATION_AUTHOR: AnnotationAuthor = { kind: "agent", id: "memoar-distillation", name: "Distillation" };
