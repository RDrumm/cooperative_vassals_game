/** Every event handler the server's world uses, in one table. */
import { bearerHandlers } from "./bearers.ts";
import { qaHandlers } from "./qa.ts";
import type { EventHandlers } from "./settle.ts";
import { unitHandlers } from "./units.ts";

export const worldHandlers: EventHandlers = { ...bearerHandlers, ...qaHandlers, ...unitHandlers };
