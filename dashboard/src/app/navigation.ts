import { Activity, Banknote, Handshake, ChartNoAxesColumn, HeartPulse, Images, LifeBuoy, MessageSquareText, Package, Receipt, ShieldAlert, ShieldCheck, Tags, TrendingUp, Wrench } from "lucide-react";
import { Bot, Boxes, Cable, ChartSpline, Coins, Filter, Gauge, LayoutDashboard, Layers, Server, Settings, SlidersHorizontal, Sparkles, Terminal, TerminalSquare, Users } from "lucide-react";

export interface NavEntry {
  to: string;
  label: string;
  icon: typeof Boxes;
  badge?: string;
  /** When set, clicking this entry switches the sidebar page instead of navigating. */
  switchTo?: 0 | 1;
}

export const NAV_GROUPS: { label: string; items: NavEntry[] }[] = [
  {
    label: "Main",
    items: [
      { to: "/overview", label: "Overview", icon: LayoutDashboard },
      { to: "/usage", label: "Usage", icon: ChartSpline },
      { to: "/key-usage", label: "Key Usage", icon: ChartNoAxesColumn },
      { to: "/providers", label: "Providers", icon: Cable },
    ],
  },
  {
    label: "Store",
    items: [
      { to: "/orders", label: "Orders & Promos", icon: Receipt },
      { to: "/support", label: "Support", icon: LifeBuoy },
      { to: "/customers", label: "Customers", icon: Users },
      { to: "/packages", label: "Packages", icon: Package },
      { to: "/resellers", label: "Resellers", icon: Handshake },
      { to: "/growth", label: "Growth", icon: TrendingUp },
      { to: "/profit", label: "Profit", icon: Banknote },
      { to: "/maintenance", label: "Maintenance", icon: Wrench },
    ],
  },
  {
    label: "Control",
    items: [
      { to: "/abuse", label: "Abuse & Tokens", icon: ShieldAlert },
      { to: "/reseller-notice", label: "Anti-Reseller", icon: ShieldCheck },
      { to: "/rebranding", label: "Model Rebranding", icon: Tags },
      { to: "/model-prompts", label: "Model Prompts", icon: MessageSquareText },
      { to: "/media", label: "Media", icon: Images },
      { to: "/buyers", label: "Buyers", icon: Users },
      { to: "/combos-routes", label: "Combos", icon: Layers },
      { to: "/quota", label: "Quota Management", icon: Gauge },
      { to: "/routing-health", label: "Routing Health", icon: Activity },
      { to: "/account-health", label: "Account Health", icon: HeartPulse },
      { to: "/proxy-requests", label: "Proxy & Requests", icon: SlidersHorizontal },
    ],
  },
  {
    label: "Tools",
    items: [
      { to: "/customization", label: "Customization", icon: SlidersHorizontal },
      { to: "/filter-sanitize", label: "Filter Sanitize", icon: Filter },
      { to: "/token-saver", label: "Token Saver", icon: Coins },
      { to: "/cli-tools", label: "CLI Tools", icon: TerminalSquare },
      { to: "/persona-playground", label: "Persona Playground", icon: Bot },
      { to: "/playground", label: "AI Playground", icon: Sparkles },
      { to: "/coolify", label: "Coolify", icon: Server },
    ],
  },
  {
    label: "System",
    items: [
      { to: "/console-log", label: "Console Log", icon: Terminal },
      { to: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

export const TITLES: Record<string, { title: string; sub: string; mobileSub: string }> = {
  "/overview": { title: "Overview", sub: "Traffic, endpoints, and fast shortcuts", mobileSub: "Traffic & shortcuts" },
  "/usage": { title: "Usage", sub: "Usage summary and request overview", mobileSub: "Request activity" },
  "/providers": { title: "Providers", sub: "All supported AI providers", mobileSub: "All AI providers" },
  "/combos-routes": { title: "Combos & Routes", sub: "Aliases, combos, and fusion routing", mobileSub: "Routing" },
  "/abuse": { title: "Abuse & Tokens", sub: "Fair use, automatic suspension, unbans and token balances", mobileSub: "Bans & tokens" },
  "/orders": { title: "Orders & Promos", sub: "Review bot orders and manage discount codes", mobileSub: "Orders & promos" },
  "/support": { title: "Support", sub: "Tickets buyers open in the bot", mobileSub: "Tickets" },
  "/growth": { title: "Growth", sub: "Free trial, referrals, compensation and the buyer funnel", mobileSub: "Trial & referrals" },
  "/maintenance": { title: "Maintenance", sub: "Pause every customer key and tell buyers on Telegram", mobileSub: "Pause customer keys" },
  "/profit": { title: "Profit", sub: "Revenue against upstream cost, per package", mobileSub: "Revenue & cost" },
  "/resellers": { title: "Resellers", sub: "Reseller keys and the sub-keys they made for their customers", mobileSub: "Resellers & sub-keys" },
  "/packages": { title: "Packages", sub: "Unlimited and per-token packages sold in the bot and on the website", mobileSub: "Packages" },
  "/customers": { title: "Customers", sub: "Limits, plans, and expiry for keys sold through the bot", mobileSub: "Customer keys" },
  "/rebranding": { title: "Model Rebranding", sub: "Your model names, with real providers hidden", mobileSub: "Model names" },
  "/reseller-notice": { title: "Anti-Reseller", sub: "Notice added to responses at random intervals", mobileSub: "Response notice" },
  "/model-prompts": { title: "Model Prompts", sub: "A system prompt added to every request for one model", mobileSub: "System prompts" },
  "/account-health": { title: "Account Health", sub: "Check every stored API key against its provider", mobileSub: "Key checks" },
  "/key-usage": { title: "Key Usage", sub: "Requests and tokens for every API key", mobileSub: "Usage per key" },
  "/media": { title: "Media", sub: "Image, audio and embedding endpoints", mobileSub: "Images & audio" },
  "/buyers": { title: "Buyers", sub: "Opencode buyer keys, licenses, and usage", mobileSub: "Buyer keys" },  "/combos": { title: "Combos & Routes", sub: "Aliases, combos, and fusion routing", mobileSub: "Routing" },
  "/quota": { title: "Quota Management", sub: "Provider account limits and reset windows", mobileSub: "Quota & resets" },
  "/routing-health": { title: "Routing Health", sub: "Provider circuits and key cooldowns, live", mobileSub: "Circuits & cooldowns" },
  "/proxy-requests": { title: "Proxy & Requests", sub: "Routing and request policy controls", mobileSub: "Proxy controls" },
  "/console-log": { title: "Console Log", sub: "Request and probe activity", mobileSub: "Request activity" },
  "/customization": { title: "Customization", sub: "Background, sidebar icon, and appearance controls", mobileSub: "Appearance" },
  "/filter-sanitize": { title: "Filter Sanitize", sub: "Reasoning tag stripping and response content filtering", mobileSub: "Filter" },
  "/token-saver": { title: "Token Saver", sub: "Reduce token usage with compact encoding and caching", mobileSub: "Tokens" },
  "/cli-tools": { title: "CLI Tools", sub: "Configure CLI tools for terminal access", mobileSub: "CLI config" },
  "/cli-tools/:toolId": { title: "CLI Tool", sub: "Tool configuration", mobileSub: "Tool config" },
  "/persona-playground": { title: "Persona Playground", sub: "Global persona, Hermes sync, and host monitoring", mobileSub: "Persona & monitor" },
  "/playground": { title: "AI Playground", sub: "Run a live request through configured routes", mobileSub: "Live AI requests" },
  "/coolify": { title: "Coolify", sub: "Instance monitoring and deployed projects", mobileSub: "Deployments" },
  "/settings": { title: "Settings", sub: "Security, backup, runtime toggles", mobileSub: "Security & runtime" },
};
