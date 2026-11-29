import { type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { toJSONSchema } from 'zod';
import { Errors } from './api-error.js';

/** Validates and parses a request body with a shared zod schema. */
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw Errors.validation('Request body is invalid', {
        fields: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return result.data;
  }
}

/** OpenAPI body schema generated from the same zod schema used for validation. */
export function openApiSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...json } = toJSONSchema(schema) as Record<string, unknown>;
  return json;
}
