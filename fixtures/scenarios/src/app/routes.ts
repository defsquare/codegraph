import { DomainError } from "../domain/errors.js";
import { Mailer } from "../infra/mailer.js";
import { defineOperation, type Context } from "./define.js";
import { complete, type CompleteInput, type Order } from "./service.js";

export function routes(): void {
  defineOperation({
    name: "complete_order",
    method: "POST",
    path: "/orders/{id}/complete",
    handle: (input: CompleteInput, context: Context) => {
      if (context.user === undefined) {
        throw new DomainError("UNAUTHORIZED", "Sign in first");
      }
      if (input.id === "") {
        throw new DomainError("INPUT_INVALID", "An order id is required");
      }
      return complete(input, new Mailer());
    },
  });

  defineOperation({
    name: "cancel_order",
    method: "POST",
    path: "/orders/{id}/cancel",
    handle: (input: { id: string }) => {
      throw new DomainError("CANCEL_FORBIDDEN", `Order ${input.id} cannot be cancelled here`);
    },
  });
}
