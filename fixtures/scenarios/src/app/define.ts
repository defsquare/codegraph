export interface Context {
  readonly user?: string;
}

export interface Operation<I> {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly handle: (input: I, context: Context) => unknown;
}

/** Declares an operation of the API: the router reads the object, the handler is wired by value. */
export function defineOperation<I>(operation: Operation<I>): Operation<I> {
  return operation;
}
