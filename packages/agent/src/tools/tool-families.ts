/** Public tool families. Members are internal operations, never additional
 * model-callable aliases. Keep unrelated resources and destructive boundaries separate. */
export const TOOL_FAMILIES = [
  {
    name: "query_conversation",
    label: "Read conversation",
    description:
      "Read conversation history: search exact past wording, retrieve recent turns, list the global conversations, or inspect a stored summary. A summary is not a verbatim transcript.",
    members: {
      search: "search_conversation",
      recent: "get_recent_turns",
      threads: "list_conversation_threads",
      summary: "get_conversation_insights",
    },
  },
  {
    name: "query_reading_stats",
    label: "Reading statistics",
    description:
      "Read reading statistics: overview, live settled plus pending time, or historical trends. Choose the view that answers the question.",
    members: { overview: "get_reading_stats", time: "get_reading_time", trends: "get_reading_insights" },
  },
  {
    name: "query_book_references",
    label: "Read book references",
    description:
      "List source references or read a returned reference. Preserve its versioned book location and reading boundary.",
    members: { list: "list_book_references", read: "read_book_reference" },
  },
] as const;
