import { invalidateSessions } from "../runtimes/session.ts";
import { z } from "zod";
import { Store, digest, ensure, uid } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import {
  Files,
  address,
  bodySchema,
  keySchema,
  scopes,
  type Entry,
  type Head,
} from "./files.ts";
import { SearchIndex } from "./search.ts";
import { enqueue } from "../events/index.ts";
import { retract } from "./retract.ts";
import { rememberChange } from "../learning/state.ts";
import { hotView, type MemoryUsage } from "./context.ts";
import { clock, memoryInput, priority, queryInput } from "./inputs.ts";

export { memoryInput, queryInput } from "./inputs.ts";

export class Memory {
  files: Files;
  store: Store;
  index = new SearchIndex();

  constructor(store: Store) {
    this.store = store;
    this.files = new Files(store.home);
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

  private visible(
    conversationId: string,
    entry: Entry,
    current = this.conversation(conversationId),
  ) {
    if (current.visibility === "shared" && !entry.outline && entry.visibility === "private")
      return false;
    return entry.scope === "project"
      ? entry.project === current.projectId
      : entry.scope !== "conversation" ||
          entry.conversation === conversationId;
  }

  private rows(conversationId?: string, includeArchive = false, owner = false) {
    this.files.refresh();
    const current = conversationId
      ? this.conversation(conversationId)
      : undefined;
    return [...this.files.entries.values()]
      .filter(
        (entry) =>
          (includeArchive || !entry.archived) &&
          (owner || entry.status === "confirmed") &&
          (!conversationId ||
            this.visible(conversationId, entry, current)),
      )
      .sort((left, right) => right.updated - left.updated);
  }

  private status(row: Entry) {
    return row.archived ? "archived" : row.status;
  }

  private view(row: Entry, includeBody = true, shared = false, hotIds?: ReadonlySet<string>): Item {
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
      status: this.status(row),
      pinned: !!row.pinned,
      tier,
      recallCount: use?.recallCount ?? 0,
      revision: row.revision,
      updated: row.updated * 1000,
      created: (row.recorded_at ?? row.updated) * 1000,
      title: includeBody
        ? this.files.text(row, shared)
        : shared && row.outline
          ? row.outline
          : row.preview,
      source: row.source_message_id,
      provenance: row.provenance,
    };
  }

  owner(conversationId?: string, includeArchive = true) {
    const shared = !!(conversationId && this.isShared(conversationId));
    return this.rows(conversationId, includeArchive, true).map((row) =>
      this.view(row, true, shared),
    );
  }

  page(conversationId: string, query: unknown) {
    const {
      offset,
      limit,
      query: term,
      status,
    } = z
      .object({
        ...queryInput,
        status: z.enum(["confirmed", "proposed", "archived"]).optional(),
      })
      .parse(query);
    const shared = this.isShared(conversationId);
    const allVisible = this.rows(conversationId, true, true);
    const confirmed = allVisible.filter(
      (row) => row.status === "confirmed",
    );
    const hotIds = new Set(
      hotView(this.files, confirmed, shared, this.usageMap(confirmed)).kept.keys(),
    );
    const rows = allVisible
      .filter((row) => !status || this.status(row) === status)
      .sort(
        (left, right) =>
          Number(!!right.pinned) - Number(!!left.pinned) ||
          right.updated - left.updated,
      );
    const result = term
      ? rows.filter((row) =>
          [row.key, this.files.text(row, shared)].some((text) =>
            text.toLowerCase().includes(term.toLowerCase()),
          ),
        )
      : rows;
    return {
      total: result.length,
      items: result
        .slice(offset, offset + limit)
        .map((row) => this.view(row, true, shared, hotIds)),
      invalidFiles: this.files.errors.length,
    };
  }

  catalog(conversationId: string) {
    const shared = this.isShared(conversationId);
    return this.rows(conversationId, true, true).map((row) =>
      this.view(row, false, shared),
    );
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
    const { query, offset, limit, includeArchive } = z
      .object(queryInput)
      .parse(args);
    const all = this.rows(conversationId, includeArchive);
    const shared = this.isShared(conversationId);
    const found = query
      ? this.index.search(this.files, all, query, shared)
      : all;
    return {
      total: found.length,
      items: found.slice(offset, offset + limit).map((row) => {
        if (!query) {
          const { title, ...meta } = this.view(row, false);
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
    return candidates.find(
      (row) =>
        row.status === "confirmed" &&
        (includeArchive || !row.archived) &&
        this.visible(conversationId, row),
    );
  }

  get(
    conversationId: string,
    ref: string,
    includeArchive = false,
  ) {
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
    const args = z.object(memoryInput).parse(input);
    const now = clock();
    const key = args.key || digest(args.title).slice(0, 16);
    const target = {
      ...this.location(conversationId, args.scope || "conversation"),
      key,
    };
    this.files.refresh();
    const old = this.files.byAddress.get(address(target));
    if (old) {
      ensure(
        this.visible(conversationId, old) &&
          !old.archived &&
          this.files.read(old).body === args.title,
        "Memory already exists; check it before updating",
        409,
      );
      if (!runId && old.status === "proposed") {
        this.change(conversationId, "confirm", { id: old.id });
        return this.get(conversationId, old.id);
      }
      return this.view(old, true, this.isShared(conversationId));
    }
    const row = this.files.write(
      {
        ...target,
        id: uid("memory"),
        revision: 1,
        generated_key: !args.key,
        source: conversationId,
        source_message_id: runId
          ? this.store.get(runId)?.messageId
          : undefined,
        recorded_at: now,
        updated: now,
        visibility: "private",
        provenance: runId ? "own" : "owner_verified",
        status: runId ? "proposed" : "confirmed",
      },
      args.title,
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
        rememberChange(this.store, conversationId, row.id);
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
    args: Record<string, unknown>,
  ) {
    this.files.refresh();
    const entryId = String(args.id ?? "");
    const row = this.files.entries.get(entryId);
    ensure(
      row && this.visible(conversationId, row),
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
        invalidateSessions(this.store);
        if (
          head.source_message_id &&
          this.store.findMessage(head.source_message_id)?.conversationId ===
            head.source
        )
          retract(this.store, head.source_message_id);
        if (this.store.get("use_" + row.id))
          this.store.del("use_" + row.id);
        this.store.emit("memory.forgotten", conversationId, row.id);
      });
      this.index.forget(this.files, row.id);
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
      ensure(row.status === "proposed", "Select a proposed memory");
      Object.assign(next, {
        status: "confirmed",
        provenance: "owner_verified",
        approved_at: now,
        approved_by: "owner",
      });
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
    else if (op === "update") text = bodySchema.parse(args.title);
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
    const rows = this.rows(conversationId);
    const changed = new Set(changes);
    const current = this.conversation(conversationId);
    return {
      count: rows.filter((row) => changed.has(row.id)).length,
      pressure: hotView(
        this.files,
        rows,
        current.visibility === "shared",
        this.usageMap(rows),
      ).pressure,
    };
  }

  hot(conversationId: string, refs: string[] = []) {
    const rows = this.rows(conversationId, true);
    const current = this.conversation(conversationId);
    const shared = current.visibility === "shared";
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

  removeConversation(conversationId: string) {
    for (const row of this.rows(undefined, true, true))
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
