import { DomainError } from "../domain/errors.js";
import { defineOperation } from "./define.js";

/** A second version of the API that declares an operation of the same name. */
export function routesV2(): void {
  defineOperation({
    name: "cancel_order",
    method: "DELETE",
    path: "/v2/orders/{id}",
    handle: (input: { id: string }) => {
      throw new DomainError("CANCEL_FORBIDDEN", `Order ${input.id} cannot be cancelled`);
    },
  });
}
