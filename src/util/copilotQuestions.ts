import type { CreateElicitationRequest, ElicitationContentValue, ElicitationSchema } from "@agentclientprotocol/sdk";

export interface QuestionField {
  name: string;
  type: "string" | "number" | "integer" | "boolean" | "array";
  title: string;
  description?: string;
  required: boolean;
  choices?: { value: string; label: string }[];
  initial?: ElicitationContentValue;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
}

export function questionFields(request: CreateElicitationRequest): QuestionField[] | null {
  if (request.mode !== "form" || !request.requestedSchema || typeof request.requestedSchema !== "object") return null;
  const schema = request.requestedSchema as ElicitationSchema;
  const fields: QuestionField[] = [];
  for (const [name, property] of Object.entries(schema.properties ?? {})) {
    if (!["string", "number", "integer", "boolean", "array"].includes(property.type)) return null;
    const field = property as unknown as {
      type: QuestionField["type"]; title?: string; description?: string; default?: ElicitationContentValue;
      enum?: string[]; enumNames?: string[]; oneOf?: { const: string; title: string }[];
      items?: { enum?: string[]; anyOf?: { const: string; title: string }[] };
      minimum?: number; maximum?: number; minItems?: number; maxItems?: number; minLength?: number; maxLength?: number;
      pattern?: string; format?: string;
    };
    const options = field.type === "array" ? field.items : field;
    const titled = field.type === "array" ? field.items?.anyOf : field.oneOf;
    const choices = titled?.map((option) => ({ value: option.const, label: option.title })) ??
      options?.enum?.map((value, index) => ({ value, label: field.type === "string" ? field.enumNames?.[index] ?? value : value }));
    if (field.type === "array" && !choices) return null;
    fields.push({
      name, type: field.type, title: field.title || name, description: field.description,
      required: schema.required?.includes(name) ?? false, choices, initial: field.default,
      min: field.type === "array" ? field.minItems : field.minimum,
      max: field.type === "array" ? field.maxItems : field.maximum,
      minLength: field.minLength, maxLength: field.maxLength,
      pattern: field.pattern, format: field.format,
    });
  }
  return fields;
}
