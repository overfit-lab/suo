import { z } from "zod";

export const idSchema = z.string().regex(/^[\w-]{1,100}$/);
