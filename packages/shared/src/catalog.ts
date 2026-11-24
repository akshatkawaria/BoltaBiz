import { z } from 'zod';
import {
  aliasListSchema,
  factorSchema,
  idSchema,
  nameSchema,
  PARTY_TYPES,
  UNIT_KINDS,
} from './inputs.js';

export const createUnitSchema = z.object({
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_-]{0,19}$/, 'Code must be short, lowercase, and start with a letter'),
  name: nameSchema,
  nameHi: nameSchema.optional(),
  kind: z.enum(UNIT_KINDS),
  aliases: aliasListSchema,
});
export type CreateUnitInput = z.input<typeof createUnitSchema>;

export const createItemSchema = z
  .object({
    name: nameSchema,
    nameHi: nameSchema.optional(),
    category: z.string().trim().max(60).optional(),
    baseUnitId: idSchema,
    aliases: aliasListSchema,
    /** Product-specific conversions: 1 unit = factor × base unit. The base unit is added automatically. */
    units: z
      .array(z.object({ unitId: idSchema, factor: factorSchema }))
      .max(20)
      .default([]),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.units.forEach((unit, index) => {
      if (seen.has(unit.unitId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['units', index, 'unitId'],
          message: 'Duplicate unit',
        });
      }
      seen.add(unit.unitId);
      if (unit.unitId === value.baseUnitId && !/^0*1(\.0+)?$/.test(unit.factor)) {
        ctx.addIssue({
          code: 'custom',
          path: ['units', index, 'factor'],
          message: 'The base unit must have factor 1',
        });
      }
    });
  });
export type CreateItemInput = z.input<typeof createItemSchema>;

export const createGodownSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{1,10}$/, 'Code must be 1–10 letters, digits or hyphens'),
  name: nameSchema,
  nameHi: nameSchema.optional(),
});
export type CreateGodownInput = z.input<typeof createGodownSchema>;

export const createPartySchema = z.object({
  name: nameSchema,
  type: z.enum(PARTY_TYPES),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{10,13}$/, 'Phone must be 10–13 digits')
    .optional(),
  aliases: aliasListSchema,
});
export type CreatePartyInput = z.input<typeof createPartySchema>;
