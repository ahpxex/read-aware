import type { DomainActor } from "@/platform/domain-actor";

/** Who opened an image view, and who closed it once it is closed. */
export type ImageViewLifetime = { opening: DomainActor; closedBy?: DomainActor };
