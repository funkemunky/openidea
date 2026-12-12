import { Facet } from "@codemirror/state";
import type { EditorDocContext } from "@/editor/api";

export const lspDoc = Facet.define<EditorDocContext, EditorDocContext | null>({
  combine: (values) => values[0] ?? null,
});
