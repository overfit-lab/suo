import { invalidateSessions } from "../storage/sessions.ts";
import { Store, digest, ensure, uid } from "../storage/index.ts";
import type { MemoryItem } from "../contracts/memory.ts";
import { memoryAddSchema, memoryPageSchema, memoryRecallSchema } from "../contracts/memory.ts";
import { Files, address, contentSchema, keySchema, scopes, type Entry, type Head } from "./files.ts";
import { SearchIndex } from "./search.ts";
import { isExpired, queryStatus, queryVisible, queryVisibleEntries, selectMemoryEntries } from "./query.ts";
import { enqueue } from "../events/index.ts";
import { storeConversationProjection, type MemoryConversationProjection } from "./retract.ts";
import { hotView, type MemoryUsage } from "./context.ts";
import { clock, priority } from "./constants.ts";

export type MemoryChangeListener = (store: Store, conversationId: string, memoryId: string) => void;

export class Memory {
  files: Files;
  store: Store;
  index: SearchIndex;
  projection: MemoryConversationProjection;
  private onChange?: MemoryChangeListener;

  constructor(
    store: Store,
    projection: MemoryConversationProjection = storeConversationProjection(store),
    onChange?: MemoryChangeListener,
  ) {
    this.store = store;
    this.files = new Files(store.home, store);
    this.index = new SearchIndex(store);
    this.projection = projection;
    this.onChange = onChange;
  }

  private conversation(conversationId: string) {
    return this.store.need(conversationId, "conversation");
  }

  private isShared(conversationId: string) {
    return this.conversation(conversationId).visibility === "shared";
  }

  private location(conversationId: string, scope: Head["scope"]) {
    const conversation = this.conversation(conversationId);
    const project = conversation.projectId;
    ensure(
      scope !== "project" || (project && this.store.get(project)?.kind === "project"),
      "Link a project first",
    );
    return {
      scope,
      project: scope === "project" ? project : undefined,
      conversation: scope === "conversation" ? conversationId : undefined,
    };
  }

  private visibleEntries(conversationId?: string) {
    return queryVisibleEntries(
      this.files,
      conversationId,
      conversationId ? this.conversation(conversationId) : undefined,
    );
  }

  private select(
    shared: boolean,
    entries: Entry[],
    options: Parameters<typeof selectMemoryEntries>[4],
  ) {
    return selectMemoryEntries(
      this.files,
      this.index,
      shared,
      entries,
      options,
    );
  }

  private view(row: Entry, includeContent = true, shared = false, hotIds?: ReadonlySet<string>): MemoryItem {
    const use = this.store.get("use_" + row.id);
    const tier = row.archived
      ? "archived"
      : row.scope === "scoped"
        ? "scoped"
        : row.pinned && (!hotIds || hotIds.has(row.id))
          ? "pinned"
          : hotIds?.has(row.id)
            ? "hot"
            : "cold";
    return {
      id: row.id,
      kind: "memory",
      conversationId: row.conversation || "",
      key: row.key,
      name: row.generated_key ? undefined : row.key,
      address: row.address,
      scope: row.scope,
      project: row.project,
      conversation: row.conversation || "",
      status: queryStatus(row),
      pinned: !!row.pinned,
      tier,
      recallCount: use?.recallCount ?? 0,
      revision: row.revision,
      updated: row.updated * 1000,
      created: (row.recorded_at ?? row.updated) * 1000,
      content: includeContent
        ? this.files.text(row, shared)
        : shared && row.outline
          ? row.outline
          : row.preview,
      ...(row.pending_content && !shared
        ? { pendingContent: row.pending_content }
        : {}),
      ...(row.origin_sent_at !== undefined
        ? { originSentAt: row.origin_sent_at * 1000 }
        : {}),
      ...(row.origin_tz ? { originTimezone: row.origin_tz } : {}),
      ...(row.expires_at !== undefined
        ? { expiresAt: row.expires_at * 1000 }
        : {}),
      source: row.source_message_id,
      provenance: row.provenance,
    };
  }

  owner(conversationId?: string, includeArchive = true) {
    const { shared, entries } = this.visibleEntries(conversationId);
    return this.select(shared, entries, {
      includeArchive,
      includeProposed: true,
    }).matched.map((row) => this.view(row, true, shared));
  }

  page(conversationId: string, query: unknown) {
    const parsed = memoryPageSchema.parse(query);
    const { shared, entries } = this.visibleEntries(conversationId);
    const confirmed = entries.filter((row) => row.status === "confirmed");
    const hotIds = new Set(
      hotView(this.files, confirmed, shared, this.usageMap(confirmed)).kept.keys(),
    );
    const result = this.select(shared, entries, {
      query: parsed.query,
      includeArchive: parsed.includeArchive,
      includeProposed: true,
      status: parsed.status,
    }).matched;
    return {
      total: result.length,
      items: result
        .slice(parsed.offset, parsed.offset + parsed.limit)
        .map((row) => this.view(row, true, shared, hotIds)),
      invalidFiles: this.files.errors.length,
    };
  }

  catalog(conversationId: string) {
    const { shared, entries } = this.visibleEntries(conversationId);
    return this.select(shared, entries, {
      includeArchive: true,
      includeProposed: true,
    }).matched.map((row) => this.view(row, false, shared));
  }

  private usage(row: Entry, via: "hot" | "recall" | "inject") {
    const key = "use_" + row.id;
    const old = this.store.get(key);
    const now = Date.now();
    if (via === "hot") {
      if (!old || old.updated < now - 3600000)
        this.store.put(
          "memoryUse",
          {
            via,
            count: (old?.count || 0) + 1,
            recallCount: old?.recallCount || 0,
            lastRecalled: old?.lastRecalled,
          },
          key,
        );
      return;
    }
    this.store.put(
      "memoryUse",
      {
        via,
        count: (old?.count || 0) + 1,
        recallCount: (old?.recallCount || 0) + 1,
        lastRecalled: now,
      },
      key,
    );
  }

  private usageMap(rows: Entry[]) {
    const map = new Map<string, MemoryUsage>();
    for (const row of rows) {
      const use = this.store.get("use_" + row.id);
      if (use)
        map.set(row.id, {
          count: use.count,
          recallCount: use.recallCount,
          lastRecalled: use.lastRecalled,
        });
    }
    return map;
  }

  recall(conversationId: string, args: unknown) {
    const { query, offset, limit, includeArchive } =
      memoryRecallSchema.parse(args);
    const { shared, entries } = this.visibleEntries(conversationId);
    const found = this.select(shared, entries, {
      query,
      includeArchive,
      includeProposed: false,
    }).matched;
    return {
      total: found.length,
      items: found.slice(offset, offset + limit).map((row) => {
        if (!query) {
          const { content, ...meta } = this.view(row, false);
          return meta;
        }
        this.usage(row, "recall");
        return this.view(row, true, shared);
      }),
    };
  }

  resolve(
    conversationId: string,
    ref: string,
    includeArchive = false,
  ) {
    const direct =
      this.files.byAddress.get(ref) || this.files.entries.get(ref);
    const candidates = direct
      ? [direct]
      : [...this.files.entries.values()]
          .filter((row) => row.key === ref)
          .sort((left, right) => priority[right.scope] - priority[left.scope]);
    const current = this.conversation(conversationId);
    const nowSec = clock();
    return candidates.find(
      (row) =>
        row.status === "confirmed" &&
        (includeArchive || (!row.archived && !isExpired(row, nowSec))) &&
        queryVisible(conversationId, row, current),
    );
  }

  get(conversationId: string, ref: string, includeArchive = false) {
    this.files.refresh();
    const row = this.resolve(conversationId, ref, includeArchive);
    ensure(row, "Select an available memory", 404);
    this.usage(row, "recall");
    return this.view(row, true, this.isShared(conversationId));
  }

  add(conversationId: string, input: unknown, runId?: string) {
    ensure(
      !this.isShared(conversationId),
      "Manage memories in a private conversation",
    );
    const args = memoryAddSchema.parse(input);
    const now = clock();
    let expiresAtSec: number | undefined;
    if (args.expiresAt !== undefined) {
      const parsedMs = Date.parse(args.expiresAt);
      ensure(Number.isFinite(parsedMs), "Provide a valid ISO date for expiresAt");
      expiresAtSec = Math.floor(parsedMs / 1000);
    }
    const sourceMessageId = runId
      ? this.store.get(runId)?.messageId
      : undefined;
    const sourceMessage = sourceMessageId
      ? this.store.findMessage(sourceMessageId)
      : undefined;
    const originSentAt = sourceMessage
      ? Math.floor(sourceMessage.created / 1000)
      : undefined;
    const originTz = sourceMessage
      ? this.store.prefs().timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
      : undefined;
    const key = args.key || digest(args.content).slice(0, 16);
    const target = {
      ...this.location(conversationId, args.scope || "conversation"),
      key,
    };
    this.files.refresh();
    const old =
      this.files.byAddress.get(address(target)) ??
      (runId && args.key && !args.scope
        ? this.resolve(conversationId, args.key, false)
        : undefined);
    if (old) {
      ensure(
        queryVisible(conversationId, old, this.conversation(conversationId)) &&
          !old.archived,
        "Memory already exists; check it before updating",
        409,
      );
      const { head, body } = this.files.read(old);
      if (body === args.content) {
        if (!runId && old.status === "proposed") {
          this.change(conversationId, "confirm", { id: old.id });
          return this.get(conversationId, old.id);
        }
        return this.view(old, true, this.isShared(conversationId));
      }
      ensure(
        !!runId,
        "Memory already exists; check it before updating",
        409,
      );
      if (old.status === "proposed") {
        const updated = this.files.write(
          {
            ...head,
            id: old.id,
            updated: now,
            source_message_id: sourceMessageId ?? head.source_message_id,
            origin_sent_at: originSentAt ?? head.origin_sent_at,
            origin_tz: originTz ?? head.origin_tz,
            ...(expiresAtSec !== undefined ? { expires_at: expiresAtSec } : {}),
          },
          args.content,
          old,
        );
        return this.changed(conversationId, updated, false);
      }
      const revised = this.files.write(
        {
          ...head,
          id: old.id,
          updated: now,
          pending_content: args.content,
          ...(expiresAtSec !== undefined ? { expires_at: expiresAtSec } : {}),
        },
        body,
        old,
      );
      return this.changed(conversationId, revised, false);
    }
    const row = this.files.write(
      {
        ...target,
        id: uid("memory"),
        revision: 1,
        generated_key: !args.key,
        source: conversationId,
        source_message_id: sourceMessageId,
        origin_sent_at: originSentAt,
        origin_tz: originTz,
        expires_at: expiresAtSec,
        recorded_at: now,
        updated: now,
        visibility: "private",
        provenance: runId ? "own" : "owner_verified",
        status: runId ? "proposed" : "confirmed",
      },
      args.content,
    );
    return this.changed(conversationId, row);
  }

  private changed(
    conversationId: string,
    row: Entry,
    confirmed = true,
  ) {
    this.store.tx(() => {
      this.store.emit("memory.updated", conversationId, row.id);
      if (row.status === "confirmed" && !row.archived)
        this.onChange?.(this.store, conversationId, row.id);
      if (confirmed && row.status === "confirmed" && !row.archived)
        enqueue(this.store, conversationId, {
          kind: "memory.confirmed",
          id: row.id + "_" + row.revision,
          source: "memory",
          memoryId: row.id,
        });
    });
    return this.view(row);
  }

  change(
    conversationId: string,
    op: string,
    args: {
      id?: unknown;
      expectedRevision?: unknown;
      content?: unknown;
      scope?: unknown;
      key?: unknown;
    },
  ) {
    this.files.refresh();
    const entryId = String(args.id ?? "");
    const row = this.files.entries.get(entryId);
    ensure(
      row && queryVisible(conversationId, row, this.conversation(conversationId)),
      "Select a memory in the current scope",
    );
    ensure(
      args.expectedRevision === undefined ||
        row.revision === args.expectedRevision,
      "Memory changed; refresh",
      409,
    );
    ensure(
      !this.isShared(conversationId),
      "Manage memories in a private conversation",
    );
    const { head, body } = this.files.read(row);
    if (op === "forget") {
      this.store.tx(() => {
        if (row.scope === "conversation" && row.conversation) {
          invalidateSessions(this.store, row.conversation);
        } else if (row.scope === "project" && row.project) {
          for (const conv of this.store.all("conversation")) {
            if (conv.projectId === row.project)
              invalidateSessions(this.store, conv.id);
          }
        } else {
          invalidateSessions(this.store);
        }
        if (
          head.source_message_id &&
          this.store.findMessage(head.source_message_id)?.conversationId ===
            head.source
        ) {
          this.projection.retract(head.source_message_id);
          for (const conv of this.store.all("conversation")) {
            if (conv.parentId === head.source)
              invalidateSessions(this.store, conv.id);
          }
        }
        if (this.store.get("use_" + row.id))
          this.store.del("use_" + row.id);
        this.index.forget(this.files, row.id);
        this.store.emit("memory.forgotten", conversationId, row.id);
      });
      this.files.remove(row);
      return { ok: true };
    }
    const now = clock();
    const next = {
      ...head,
      id: row.id,
      revision: row.revision + 1,
      updated: now,
    };
    let text = body;
    if (op === "confirm") {
      if (row.status === "proposed") {
        Object.assign(next, {
          status: "confirmed",
          provenance: "owner_verified",
          approved_at: now,
          approved_by: "owner",
        });
      } else if (head.pending_content !== undefined) {
        text = contentSchema.parse(head.pending_content);
        delete next.pending_content;
        Object.assign(next, {
          provenance: "owner_verified",
          approved_at: now,
          approved_by: "owner",
        });
      } else {
        ensure(false, "Select a proposed memory");
      }
    } else if (op === "dismiss") {
      ensure(head.pending_content !== undefined, "Select a pending revision");
      delete next.pending_content;
    } else if (op === "archive") {
      next.archived_at = now;
      delete next.pinned;
    } else if (op === "restore") delete next.archived_at;
    else if (op === "pin") {
      ensure(
        row.status === "confirmed" && !row.archived && row.scope !== "scoped",
        "仅已确认的常用记忆可设为常驻",
      );
      next.pinned = true;
    } else if (op === "unpin") delete next.pinned;
    else if (op === "update") {
      text = contentSchema.parse(args.content);
      delete next.pending_content;
    }
    else if (op === "move") {
      const targetScope = scopes.parse(args.scope);
      Object.assign(next, this.location(conversationId, targetScope), {
        key: keySchema.parse(args.key ?? row.key),
        generated_key: args.key ? false : row.generated_key,
      });
      if (targetScope === "scoped") delete next.pinned;
      const conflict = this.files.byAddress.get(address(next));
      ensure(
        !conflict || conflict.id === row.id,
        "A memory with that key already exists at the destination",
        409,
      );
    } else throw new Error("Select a memory operation");
    return this.changed(
      conversationId,
      this.files.write(next, text, row),
      op === "confirm",
    );
  }

  pressure(conversationId: string, changes: string[]) {
    const { shared, entries } = this.visibleEntries(conversationId);
    const rows = this.select(shared, entries, {
      includeArchive: false,
      includeProposed: false,
    }).matched;
    const changed = new Set(changes);
    return {
      count: rows.filter((row) => changed.has(row.id)).length,
      pressure: hotView(
        this.files,
        rows,
        shared,
        this.usageMap(rows),
      ).pressure,
    };
  }

  hot(conversationId: string, refs: string[] = []) {
    const { shared, entries } = this.visibleEntries(conversationId);
    const rows = this.select(shared, entries, {
      includeArchive: true,
      includeProposed: false,
    }).matched;
    const { kept, memoryIndex } = hotView(
      this.files,
      rows,
      shared,
      this.usageMap(rows),
    );
    for (const id of kept.keys())
      this.usage(this.files.entries.get(id)!, "hot");
    const unavailable: string[] = [];
    for (const ref of new Set(refs)) {
      const row = this.resolve(conversationId, ref);
      if (!row) {
        unavailable.push(shared ? "Memory unavailable" : ref);
        continue;
      }
      if (kept.has(row.id)) continue;
      kept.set(row.id, `[${row.address}] ${this.files.text(row, shared)}`);
      this.usage(row, "inject");
    }
    return {
      memory: [...kept.values()],
      memoryIndex,
      unavailable: unavailable.length ? unavailable : undefined,
    };
  }

  expireStale(conversationId: string, nowSec = clock()) {
    const { entries } = this.visibleEntries(conversationId);
    const archived: string[] = [];
    for (const row of entries) {
      if (
        row.archived ||
        row.expires_at === undefined ||
        row.expires_at > nowSec
      )
        continue;
      this.change(conversationId, "archive", {
        id: row.id,
        expectedRevision: row.revision,
      });
      archived.push(row.id);
    }
    return archived;
  }

  removeConversation(conversationId: string) {
    this.files.refresh();
    for (const row of [...this.files.entries.values()])
      if (
        row.scope === "conversation" &&
        row.conversation === conversationId
      ) {
        if (this.store.get("use_" + row.id))
          this.store.del("use_" + row.id);
        this.index.forget(this.files, row.id);
        this.files.remove(row);
      }
  }
}
