export interface RuntimeEnv {
  // Upstream override URLs (optional).
  GENSHIN_API_URL?: string;
  GENSHIN_CONTENT_API_URL?: string;
  STARRAIL_API_URL?: string;
  STARRAIL_CONTENT_API_URL?: string;
  // Complete ZZZ raw snapshot. When configured, this takes precedence over the
  // three individual ZZZ endpoint overrides below.
  ZZZ_SNAPSHOT_API_URL?: string;
  ZZZ_API_URL?: string;
  ZZZ_ACTIVITY_API_URL?: string;
  ZZZ_CONTENT_API_URL?: string;
  SNOWBREAK_ANNOUNCE_API_URL?: string;
  // 白银之城 official site news API base (…/server/index.php).
  SILVERPALACE_API_BASE_URL?: string;
  WW_NOTICE_API_URL?: string;
  // 蓝色星原 official site notice API base (…/announce/web/announcement).
  AZURPROMILIA_NOTICE_API_URL?: string;

  // Livestream ("前瞻") redemption code sources (optional overrides).
  MIYOUSHE_USER_POST_API_URL?: string;
  MIYOUSHE_HOME_API_URL?: string;
  MIYOLIVE_INDEX_API_URL?: string;
  MIYOLIVE_CODE_API_URL?: string;
  WW_KUROBBS_SEARCH_API_URL?: string;
  WW_KUROBBS_POST_DETAIL_API_URL?: string;
  // "1"/"true" skips livestream code fetching entirely (the upstream review
  // workflow sets it: those events have no notice evidence to review against).
  LIVESTREAM_CODES_DISABLED?: string;

  // Endfield (Hypergryph bulletin) overrides (optional).
  // If ENDFIELD_CODE is set, we won't scrape the webview bundle to discover it.
  ENDFIELD_WEBVIEW_URL?: string;
  ENDFIELD_AGGREGATE_API_URL?: string;
  ENDFIELD_CODE?: string;
}
