import type { Chats } from "./index.ts";
import { isUserSource, type Item, type Message } from "../contracts/index.ts";
import { ensure, type Store } from "../storage/index.ts";

const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
function recall(text: string, topics: Item[]) {
  const terms = new Set(
    Array.from(segmenter.segment(text.slice(0, 240)))
      .filter(
        (token) =>
          token.isWordLike &&
          token.segment.length > 1 &&
          !/^(那个|这个|什么|怎么|上次|现在|之前|昨天|今天|项目|进度|继续|上回|做到|哪儿|事情|确认|已经|决定|一下|哪一步)$/.test(
            token.segment,
          ),
      )
      .map((token) => token.segment),
  );
  if (!terms.size) return [];
  const ranks = topics
    .map((topic) => {
      const content = (
        topic.title +
        " " +
        (topic.checkpoint || "")
      ).toLowerCase();
      return {
        topic,
        score: [...terms].reduce(
          (score, term) => score + (content.includes(term) ? term.length : 0),
          0,
        ),
      };
    })
    .filter((row) => row.score > 0)
    .sort((left, right) => right.score - left.score);
  return ranks
    .filter((row) => row.score >= ranks[0].score * 0.8)
    .slice(0, 5)
    .map((row) => row.topic);
}

// Only a project code or a delimited name can create a label. Ordinary words
// after 项目 carry no routing information. Existing names remain addressable.
function projectNames(text: string) {
  const names = new Map<string, string>();
  const pattern =
    /项目\s*(?:([A-Za-z0-9][A-Za-z0-9_.-]{0,79})(?=的|先|[，,。！？、\s]|$)|「([^」\n]{1,80})」|《([^》\n]{1,80})》)/gu;
  for (const match of text.matchAll(pattern)) {
    const label = match.slice(1).find(Boolean)?.trim();
    if (label) names.set(normalize("项目" + label), `项目 ${label}`);
  }
  return names;
}
const normalize = (text: string) => text.toLowerCase().replace(/\s/g, "");
function mentions(text: string, phrase: string) {
  const pos = text.indexOf(phrase);
  return pos >= 0 && !/[a-z0-9_-]/.test(text[pos + phrase.length] || "");
}
export function resolveTopic(
  chats: Chats,
  chat: Item,
  body: { text: string; topicHint?: string },
  quote: Message | null,
  source: string,
) {
  const selected = body.topicHint ?? quote?.meta.topic;
  const user = isUserSource(source);
  const separate =
    user &&
    !quote &&
    !selected &&
    /^(插个事|另外一件事|临时任务)/.test(body.text);
  const candidates: Item[] = [];
  if (selected)
    ensure(
      chats.s.need(selected, "topic").chat === chat.id,
      "话题不属于这个聊天",
    );
  if (selected || quote || separate || chat.fixed || !user)
    return {
      topic: selected ?? (separate || quote ? null : chat.focus),
      candidates,
      separate,
    };
  const named = projectNames(body.text);
  const text = normalize(body.text);
  const topics = chats.s.all("topic", chat.id);
  for (const row of topics) {
    const name = normalize(row.title);
    const alias = name.replace(/^项目/, "");
    const direct =
      named.delete(name) || (!row.automatic && mentions(text, name));
    if (
      direct ||
      ["回到", "接着聊", "再聊", "继续聊"].some(
        (prefix) =>
          mentions(text, prefix + name) || mentions(text, prefix + alias),
      )
    )
      candidates.push(row);
  }
  if (named.size === 1) {
    const [title] = named.values();
    candidates.push(chats.topic(chat.id, title, { automatic: true }));
  }
  if (!candidates.length && /那个|之前|上次|哪了|进度|做到哪|还差/.test(text))
    candidates.push(...recall(text, topics));
  return {
    topic: candidates.length > 1 ? null : (candidates[0]?.id ?? chat.focus),
    candidates,
    separate,
  };
}

// An inferred label describes a turn on the same timeline. Only deliberate
// scopes (a pinned or manually created topic) select a separate history.
export function historyScope(store: Store, chat: Item, current: Message) {
  const topic = current.meta.topic ?? null;
  const topics = store.all("topic", chat.id);
  const byId = new Map(topics.map((t) => [t.id, t]));
  const onTimeline = (id?: string | null) => !id || !!byId.get(id)?.automatic;
  const shared = !chat.fixed && !current.meta.separate && onTimeline(topic);
  return {
    topics,
    byId,
    key: shared ? ["conversation"] : ["topic", topic],
    includes: (id?: string | null) =>
      shared ? onTimeline(id) : (id ?? null) === topic,
  };
}
