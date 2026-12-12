import type { Range } from "@/bindings";

export type SymbolKind =
  | "file"
  | "module"
  | "namespace"
  | "package"
  | "class"
  | "interface"
  | "struct"
  | "enum"
  | "enumMember"
  | "trait"
  | "function"
  | "method"
  | "constructor"
  | "field"
  | "property"
  | "variable"
  | "constant"
  | "typeParameter"
  | "typeAlias"
  | "macro"
  | "event"
  | "operator"
  | "key"
  | "widget"
  | "unknown";

export type Visibility = "public" | "protected" | "package" | "private";

export type TypeFlavor = "object" | "annotation" | "abstract";

export type OutlineItem = {
  name: string;
  detail: string | null;
  kind: SymbolKind;

  range: Range;

  selection_range: Range;
  children: OutlineItem[];

  visibility?: Visibility | null;

  implements?: Range | null;

  self_type?: Range | null;

  flavor?: TypeFlavor | null;
};
