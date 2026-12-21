import { executionChat } from "../context/projectScope.ts";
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

const priority = { scoped: 4, project: 3, private: 2, chat: 1 };
import { hotView, type MemoryUsage } from "./context.ts";
import { includeArchive, readOffset } from "../tools/fields.ts";
export const memoryInput = {
  title: bodySchema,
  key: keySchema.optional(),
  scope: scopes.optional(),
};
export const queryInput = {
  query: z
    .string()
    .trim()
    .max(500)
    .default("")
    .describe("Keywords; empty lists index"),
  includeArchive,
  offset: readOffset(),
  limit: z.number().int().min(1).max(100).default(20),
};
const clock = () => Date.now() / 1000;
export class Memory {
  files: Files;
  store: Store;
  index = new SearchIndex();
  constructor(store: Store) {
    this.store = store;
    this.files = new Files(store.home);
  }
  private location(chat: string, scope: Head["scope"]) {
    const project = executionChat(this.store, chat).projectId;
    ensure(
      scope !== "project" ||
        (project && this.store.get(project)?.kind === "project"),
      "Link a project first",
    );
    return {
      scope,
      project: scope === "project" ? project : undefined,
      chat: scope === "chat" ? chat : undefined,
    };
  }
  private visible(
    chat: string,
    r: Entry,
    current = executionChat(this.store, chat),
  ) {
    if (current.shared && !r.outline && r.visibility === "private")
      return false;
    return r.scope === "project"
      ? r.project === current.projectId
      : r.scope !== "chat" || r.chat === chat;
  }
  private rows(chat?: string, includeArchive = false, owner = false) {
    this.files.refresh();
    const current = chat ? executionChat(this.store, chat) : undefined;
    return [...this.files.entries.values()]
      .filter(
        (r) =>
          (includeArchive || !r.archived) &&
          (owner || r.status === "confirmed") &&
          (!chat || this.visible(chat, r, current)),
      )
      .sort((a, b) => b.updated - a.updated);
  }
  private status(row: Entry) {
    return row.archived ? "archived" : row.status;
  }
  private view(
    r: Entry,
    includeBody = true,
    shared = false,
    hotIds?: ReadonlySet<string>,
  ): Item {
    const use = this.store.get("use_" + r.id);
    const tier = r.archived
      ? "archived"
      : r.scope === "scoped"
        ? "scoped"
        : r.pinned && (!hotIds || hotIds.has(r.id))
          ? "pinned"
          : hotIds?.has(r.id)
            ? "hot"
            : "cold";
    return {
      id: r.id,
      kind: "memory",
      key: r.key,
      name: r.generated_key ? undefined : r.key,
      address: r.address,
      scope: r.scope,
      project: r.project,
      chat: r.chat || "",
      status: this.status(r),
      pinned: !!r.pinned,
      tier,
      recallCount: use?.recallCount ?? 0,
      revision: r.revision,
      updated: r.updated * 1000,
      created: (r.recorded_at ?? r.updated) * 1000,
      title: includeBody
        ? this.files.text(r, shared)
        : shared && r.outline
          ? r.outline
          : r.preview,
      source: r.source_message_id,
      provenance: r.provenance,
    };
  }
  owner(chat?: string, includeArchive = true) {
    const shared = !!(chat && this.store.need(chat, "chat").shared);
    return this.rows(chat, includeArchive, true).map((r) =>
      this.view(r, true, shared),
    );
  }
  page(chat: string, query: unknown) {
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
    const shared = !!this.store.need(chat, "chat").shared;
    const allVisible = this.rows(chat, true, true);
    const confirmed = allVisible.filter((r) => r.status === "confirmed");
    const hotIds = new Set(
      hotView(this.files, confirmed, shared, this.usageMap(confirmed)).kept.keys(),
    );
    const rows = allVisible
      .filter((row) => !status || this.status(row) === status)
      .sort(
        (a, b) =>
          Number(!!b.pinned) - Number(!!a.pinned) || b.updated - a.updated,
      );
    const result = term
      ? rows.filter((row) =>
          [row.key, this.files.text(row, shared)].some((t) =>
            t.toLowerCase().includes(term.toLowerCase()),
          ),
        )
      : rows;
    return {
      total: result.length,
      items: result
        .slice(offset, offset + limit)
        .map((r) => this.view(r, true, shared, hotIds)),
      invalidFiles: this.files.errors.length,
    };
  }
  catalog(chat: string) {
    const shared = !!this.store.need(chat, "chat").shared;
    return this.rows(chat, true, true).map((r) => this.view(r, false, shared));
  }
  private usage(r: Entry, via: "hot" | "recall" | "inject") {
    const key = "use_" + r.id;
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
  recall(chat: string, args: unknown) {
    const { query, offset, limit, includeArchive } = z
      .object(queryInput)
      .parse(args);
    const all = this.rows(chat, includeArchive);
    const shared = !!this.store.need(chat, "chat").shared;
    const found = query
      ? this.index.search(this.files, all, query, shared)
      : all;
    return {
      total: found.length,
      items: found.slice(offset, offset + limit).map((r) => {
        if (!query) {
          const { title, ...meta } = this.view(r, false);
          return meta;
        }
        this.usage(r, "recall");
        return this.view(r, true, shared);
      }),
    };
  }
  resolve(chat: string, ref: string, includeArchive = false) {
    const direct = this.files.byAddress.get(ref) || this.files.entries.get(ref);
    const candidates = direct
      ? [direct]
      : [...this.files.entries.values()]
          .filter((r) => r.key === ref)
          .sort((a, b) => priority[b.scope] - priority[a.scope]);
    return candidates.find(
      (r) =>
        r.status === "confirmed" &&
        (includeArchive || !r.archived) &&
        this.visible(chat, r),
    );
  }
  get(chat: string, ref: string, includeArchive = false) {
    this.files.refresh();
    const row = this.resolve(chat, ref, includeArchive);
    ensure(row, "Select an available memory", 404);
    this.usage(row, "recall");
    return this.view(row, true, !!this.store.need(chat, "chat").shared);
  }
  add(chat: string, input: unknown, runId?: string) {
    ensure(!this.store.need(chat, "chat").shared, "Manage memories in a private chat");
    const args = z.object(memoryInput).parse(input);
    const now = clock();
    const key = args.key || digest(args.title).slice(0, 16);
    const target = { ...this.location(chat, args.scope || "chat"), key };
    this.files.refresh();
    const old = this.files.byAddress.get(address(target));
    if (old) {
      ensure(
        this.visible(chat, old) &&
          !old.archived &&
          this.files.read(old).body === args.title,
        "Memory already exists; check it before updating",
        409,
      );
      if (!runId && old.status === "proposed") {
        this.change(chat, "confirm", { id: old.id });
        return this.get(chat, old.id);
      }
      return this.view(old, true, !!this.store.need(chat, "chat").shared);
    }
    const row = this.files.write(
      {
        ...target,
        id: uid("memory"),
        revision: 1,
        generated_key: !args.key,
        source: chat,
        source_message_id: runId ? this.store.get(runId)?.messageId : undefined,
        recorded_at: now,
        updated: now,
        visibility: "private",
        provenance: runId ? "own" : "owner_verified",
        status: runId ? "proposed" : "confirmed",
      },
      args.title,
    );
    return this.changed(chat, row);
  }
  private changed(chat: string, row: Entry, confirmed = true) {
    this.store.tx(() => {
      this.store.emit("memory.updated", chat, row.id);
      if (row.status === "confirmed" && !row.archived)
        rememberChange(this.store, chat, row.id);
      if (confirmed && row.status === "confirmed" && !row.archived)
        enqueue(this.store, chat, {
          kind: "memory.confirmed",
          id: row.id + "_" + row.revision,
          source: "memory",
          memoryId: row.id,
        });
    });
    return this.view(row);
  }
  change(chat: string, op: string, args: any) {
    this.files.refresh();
    const r = this.files.entries.get(args.id);
    ensure(r && this.visible(chat, r), "Select a memory in the current scope");
    ensure(
      args.expectedRevision === undefined ||
        r.revision === args.expectedRevision,
      "Memory changed; refresh",
      409,
    );
    ensure(!this.store.need(chat, "chat").shared, "Manage memories in a private chat");
    const { head, body } = this.files.read(r);
    if (op === "forget") {
      this.store.tx(() => {
        invalidateSessions(this.store);
        if (
          head.source_message_id &&
          this.store.findMessage(head.source_message_id)?.chat === head.source
        )
          retract(this.store, head.source_message_id);
        if (this.store.get("use_" + r.id)) this.store.del("use_" + r.id);
        this.store.emit("memory.forgotten", chat, r.id);
      });
      this.index.forget(this.files, r.id);
      this.files.remove(r);
      return { ok: true };
    }
    const now = clock();
    const next = { ...head, id: r.id, revision: r.revision + 1, updated: now };
    let text = body;
    if (op === "confirm") {
      ensure(r.status === "proposed", "Select a proposed memory");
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
        r.status === "confirmed" && !r.archived && r.scope !== "scoped",
        "仅已确认的常用记忆可设为常驻",
      );
      next.pinned = true;
    } else if (op === "unpin") delete next.pinned;
    else if (op === "update") text = bodySchema.parse(args.title);
    else if (op === "move") {
      const targetScope = scopes.parse(args.scope);
      Object.assign(next, this.location(chat, targetScope), {
        key: keySchema.parse(args.key ?? r.key),
        generated_key: args.key ? false : r.generated_key,
      });
      if (targetScope === "scoped") delete next.pinned;
      const conflict = this.files.byAddress.get(address(next));
      ensure(!conflict || conflict.id === r.id, "A memory with that key already exists at the destination", 409);
    } else throw new Error("Select a memory operation");
    return this.changed(
      chat,
      this.files.write(next, text, r),
      op === "confirm",
    );
  }
  pressure(chat: string, changes: string[]) {
    const rows = this.rows(chat);
    const changed = new Set(changes);
    const current = this.store.need(chat, "chat");
    return {
      count: rows.filter((r) => changed.has(r.id)).length,
      pressure: hotView(this.files, rows, !!current.shared, this.usageMap(rows))
        .pressure,
    };
  }
  hot(chat: string, refs: string[] = []) {
    const rows = this.rows(chat, true);
    const current = this.store.need(chat, "chat");
    const { kept, memoryIndex } = hotView(
      this.files,
      rows,
      !!current.shared,
      this.usageMap(rows),
    );
    for (const id of kept.keys())
      this.usage(this.files.entries.get(id)!, "hot");
    const unavailable: string[] = [];
    for (const ref of new Set(refs)) {
      const row = this.resolve(chat, ref);
      if (!row) {
        unavailable.push(this.store.get(chat)?.shared ? "Memory unavailable" : ref);
        continue;
      }
      if (kept.has(row.id)) continue;
      kept.set(
        row.id,
        `[${row.address}] ${this.files.text(row, !!current.shared)}`,
      );
      this.usage(row, "inject");
    }
    return {
      memory: [...kept.values()],
      memoryIndex,
      unavailable: unavailable.length ? unavailable : undefined,
    };
  }
  removeChat(chat: string) {
    for (const r of this.rows(undefined, true, true))
      if (r.scope === "chat" && r.chat === chat) {
        if (this.store.get("use_" + r.id)) this.store.del("use_" + r.id);
        this.index.forget(this.files, r.id);
        this.files.remove(r);
      }
  }
}
