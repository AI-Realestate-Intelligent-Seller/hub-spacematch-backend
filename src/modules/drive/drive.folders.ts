// Where each person's video folder lives in the SpaceMatch Drive (pure rules; drive.service does the Drive calls):
//   Agent Videos › <Agent>                     agents without a broker, admins, ops
//   Agent Videos › <Broker> › <Agent>          agents linked to a broker (link accepted)
//   Agent Videos › <Broker>                    the broker's own folder: their clips + their agents' folders
import type { UserRow } from "../users/user.model.js";

export type FolderPerson = Pick<UserRow, "role" | "status" | "brokerId" | "brokerStatus">;

/** True when this person's folder belongs inside their broker's folder. */
export function underBroker(person: FolderPerson, broker: FolderPerson | null | undefined): boolean {
  return person.role !== "broker" && !!person.brokerId && person.brokerStatus === "active"
    && broker?.role === "broker" && broker.status === "active";
}

/** Access the person gets on their own folder. Brokers view their agents' folders (inherited from theirs) but
 *  don't edit them, so a broker's folder is shared read-only; everyone else edits their own. */
export function folderAccess(person: Pick<UserRow, "role">): "reader" | "writer" {
  return person.role === "broker" ? "reader" : "writer";
}
