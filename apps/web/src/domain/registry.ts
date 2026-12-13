import type { DomainActor } from "../platform/domain-actor";
import type { DomainActorOwners } from "./actor-owners";
/** Single runtime registry for every active product domain. */
import type { DomainGrants, DomainId } from "@read-aware/core";
import { createAnnotationsDomain } from "./annotations";
import { createConversationsDomain } from "./conversations";
import { ANNOTATION_EVENTS, CONVERSATION_EVENTS, LIBRARY_EVENTS, READING_EVENTS } from "./events";
import { createLibraryDomain } from "./library";
import { createReadingDomain } from "./reading";
import { createSettingsDomain } from "./settings/domain";
import { createMemoryDomain } from "./memory";
import { createRemindersDomain } from "./reminders";

type DomainSurface = {
  queries: object;
  commands: object;
  events: object;
};

type DomainDefinition<TSurface extends DomainSurface = DomainSurface> = {
  events: readonly string[];
  create(
    origin: DomainActor,
    lifetime?: AbortSignal,
    trackCleanup?: (work: Promise<void>) => void,
    grants?: DomainGrants,
    owners?: DomainActorOwners,
  ): TSurface;
};

export const DOMAIN_REGISTRY = {
  library: {
    events: LIBRARY_EVENTS,
    create: (
      origin: DomainActor,
      lifetime?: AbortSignal,
      cleanup?: (work: Promise<void>) => void,
      _grants?: DomainGrants,
      owners?: DomainActorOwners,
    ) => createLibraryDomain(origin, lifetime, cleanup, owners),
  },
  reading: {
    events: READING_EVENTS,
    create: (
      origin: DomainActor,
      lifetime?: AbortSignal,
      cleanup?: (work: Promise<void>) => void,
      _grants?: DomainGrants,
      owners?: DomainActorOwners,
    ) => createReadingDomain(origin, lifetime, cleanup, owners),
  },
  annotations: {
    events: ANNOTATION_EVENTS,
    create: createAnnotationsDomain,
  },
  conversations: {
    events: CONVERSATION_EVENTS,
    create: createConversationsDomain,
  },
  settings: {
    events: ["settings.changed"],
    create: (origin: DomainActor) => createSettingsDomain(origin),
  },
  memory: { events: [], create: createMemoryDomain },
  // Observed through invalidation and re-read; reminder events are not broadcast to actors.
  reminders: { events: [], create: createRemindersDomain },
} satisfies Record<DomainId, DomainDefinition>;

export type DomainApi = {
  [K in DomainId]: ReturnType<(typeof DOMAIN_REGISTRY)[K]["create"]>;
};

type DomainView<TDomain extends DomainSurface> = {
  queries: TDomain["queries"];
  commands?: TDomain["commands"];
  events: TDomain["events"];
};

export type ActorDomainView = Partial<{
  [K in DomainId]: DomainView<DomainApi[K]>;
}>;

/** Without explicit grants a caller is the host itself and acts with every domain. */
export function createDomainApi(
  origin: DomainActor,
  lifetime?: AbortSignal,
  trackCleanup?: (work: Promise<void>) => void,
  grants?: DomainGrants,
  owners?: DomainActorOwners,
): DomainApi {
  return Object.fromEntries(
    Object.entries(DOMAIN_REGISTRY).map(([id, definition]) => [
      id,
      (definition as DomainDefinition).create(origin, lifetime, trackCleanup, grants, owners),
    ]),
  ) as DomainApi;
}

export type { DomainAccess, DomainGrants, DomainId } from "@read-aware/core";

/**
 * Resolve the registry for a constrained actor. Read exposes queries/events;
 * write additionally exposes commands and implies read.
 */
export function createActorDomainView(
  origin: DomainActor,
  grants: DomainGrants,
  lifetime?: AbortSignal,
  trackCleanup?: (work: Promise<void>) => void,
  owners?: DomainActorOwners,
): ActorDomainView {
  const domains = createDomainApi(origin, lifetime, trackCleanup, grants, owners);
  const view: ActorDomainView = {};
  const mutableView = view as Record<string, unknown>;
  for (const id of Object.keys(DOMAIN_REGISTRY) as DomainId[]) {
    const access = grants[id];
    if (!access) continue;
    const domain = domains[id];
    mutableView[id] = {
      queries: domain.queries,
      events: domain.events,
      ...(access === "write" ? { commands: domain.commands } : {}),
    };
  }
  return view;
}
