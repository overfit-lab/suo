import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, MessageCircle, Search, X } from "lucide-react";
import { api, timestamp, type Message } from "../api/api";
import type { Workspace } from "../main";
import { queryKeys } from "../api/queryKeys";
import { Input } from "../components/ui/input";
import { Button } from "../components/ui/button";
import { IconButton } from "../components/Actions";
import "./search.css";

function Excerpt({ text, term }: { text: string; term: string }) {
  const index = text.toLowerCase().indexOf(term.toLowerCase());
  if (index < 0 || !term) return text.slice(0, 180);
  const start = Math.max(0, index - 56);
  const end = index + term.length;
  return (
    <>
      {start > 0 && "…"}
      {text.slice(start, index)}
      <mark>{text.slice(index, end)}</mark>
      {text.slice(end, end + 112)}
      {end + 112 < text.length && "…"}
    </>
  );
}

export function SearchPage({ data, go, initialSearch }: Workspace) {
  const [text, setText] = useState(initialSearch);
  const trimmed = text.trim();
  const [term, setTerm] = useState(trimmed);
  useEffect(() => {
    if (!trimmed) {
      setTerm("");
      return;
    }
    const timer = window.setTimeout(() => setTerm(trimmed), 250);
    return () => clearTimeout(timer);
  }, [trimmed]);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const chats = data.conversations.filter((chat) =>
    trimmed
      ? chat.title.toLowerCase().includes(trimmed.toLowerCase())
      : !chat.archived,
  );
  const messages = useQuery({
    queryKey: queryKeys.search(term),
    queryFn: () => api<Message[]>("search?q=" + encodeURIComponent(term)),
    enabled: !!term,
  });
  const hits = messages.data ?? [];
  const clear = () => {
    setText("");
    input.current?.focus();
  };
  return (
    <div
      className="search-page"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" && text) {
          event.stopPropagation();
          event.preventDefault();
          clear();
        }
        const controls = Array.from(
          results.current?.querySelectorAll("button") ?? [],
        );
        const current = controls.findIndex(
          (el) => el === document.activeElement,
        );
        if (
          event.key === "Enter" &&
          event.target === input.current &&
          text.trim() === term
        )
          controls[0]?.click();
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const next = current + (event.key === "ArrowDown" ? 1 : -1);
        if (next < 0 || next >= controls.length) input.current?.focus();
        else controls[next].focus();
      }}
    >
      <div className="search-bar">
        <Search />
        <Input
          ref={input}
          autoFocus
          aria-label="搜索聊天和历史消息"
          type="text"
          placeholder="搜索聊天和历史消息"
          value={text}
          onValueChange={setText}
        />
        {text && (
          <IconButton label="清空搜索" onClick={clear}>
            <X />
          </IconButton>
        )}
      </div>
      <div className="search-status" role="status">
        <span>
          {term
            ? messages.isError
              ? "搜索历史消息失败，请重试。"
              : messages.isFetching
                ? "正在搜索…"
                : !chats.length && !hits.length
                  ? "试试其他聊天名称或消息关键词。"
                  : `找到 ${chats.length} 个聊天，${hits.length} 条消息`
            : "最近聊天"}
        </span>
        {messages.isError ? (
          <Button variant="link" onClick={() => messages.refetch()}>
            重试
          </Button>
        ) : (
          <span className="search-hints" aria-hidden="true">
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择 · <kbd>Enter</kbd> 打开
          </span>
        )}
      </div>
      <div className="search-results" ref={results}>
        {!!chats.length && (
          <div className="search-group">
            {term && <h2>聊天</h2>}
            <div className="search-group-card">
              {chats.map((chat) => (
                <button
                  type="button"
                  key={chat.id}
                  onClick={() => go(chat.id)}
                >
                  <MessageCircle />
                  <span className="truncate">
                    <Excerpt text={chat.title} term={term} />
                  </span>
                  {chat.archived && <small>已归档</small>}
                  <ArrowUpRight />
                </button>
              ))}
            </div>
          </div>
        )}
        {!!hits.length && (
          <div className="search-group">
            <h2>历史消息</h2>
            <div className="search-group-card">
              {hits.map((hit) => (
                <button
                  type="button"
                  key={hit.id}
                  onClick={() => go(hit.conversationId, hit.id)}
                >
                  <span>
                    <small>
                      {data.conversations.find(
                        (chat) => chat.id === hit.conversationId,
                      )?.title ||
                        "已删除的聊天"}{" "}
                      · {timestamp(hit.created, data.preferences.timezone)}
                    </small>
                    <Excerpt text={hit.text} term={term} />
                  </span>
                  <ArrowUpRight />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
