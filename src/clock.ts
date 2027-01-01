/**
 * What time it is. Whoever puts the server together hands it one, and
 * everything in the server that depends on the time asks it.
 */
export type Clock = () => Date;

/** The machine's own clock, which the installed service runs by. */
export const systemClock: Clock = () => new Date();
