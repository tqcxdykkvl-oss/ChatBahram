import React, { useState, useEffect, useRef, FormEvent, useCallback } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { io, Socket } from "socket.io-client";
import { Send, Users, Trash2, LogOut, Mail, ChevronRight, Bell, EyeOff, X, Settings } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useLogin, useRegister, useUpdateProfile, useRequestUploadUrl } from "@workspace/api-client-react";
import { ProfileCover } from "@/components/profile-cover";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const queryClient = new QueryClient();
let socket: Socket | null = null;
function getSocket() {
  if (!socket) socket = io({ autoConnect: false });
  return socket;
}

const SESSION_KEY = "chat_bhrm_session";
const IGNORED_KEY = "chat_bhrm_ignored";
const DEFAULT_AVATAR = "/default-avatar.png";
const DICE = ["", "١", "٢", "٣", "٤", "٥", "٦"];
const MAX_INPUT = 188;
const ROOMS = [
  { id: "iraq-1", name: "عراقيين 1", image: "/room-photo.jpg" },
  { id: "iraq-2", name: "عراقيين 2", image: "/room-photo.jpg" },
] as const;

const ACCOUNT_FIELD_MAX = 20;
const ACCOUNT_SPECIAL_CHARACTERS = new Set(["ـ", "-", "†", "؟"]);
const ARABIC_SCRIPT_CHARACTER = /\p{Script=Arabic}/u;
const LETTER_CHARACTER = /\p{L}/u;

function isValidAccountField(value: string): boolean {
  let count = 0;
  for (const character of value) {
    if (character === " ") continue;
    const isLatinLetter = /^[A-Za-z]$/.test(character);
    const isArabicLetter = ARABIC_SCRIPT_CHARACTER.test(character) && LETTER_CHARACTER.test(character);
    const isNumber = /^[0-9\u0660-\u0669]$/.test(character);
    if (!isLatinLetter && !isArabicLetter && !isNumber && !ACCOUNT_SPECIAL_CHARACTERS.has(character)) return false;
    count++;
    if (count > ACCOUNT_FIELD_MAX) return false;
  }
  return count > 0;
}
const COUNTED_MESSAGE_CHARACTER = /[\p{L}\p{N}]/u;

function limitMessageCharacters(value: string, max = MAX_INPUT): string {
  let counted = 0;
  let result = "";
  for (const character of value) {
    if (COUNTED_MESSAGE_CHARACTER.test(character)) {
      if (counted >= max) continue;
      counted++;
    }
    result += character;
  }
  return result;
}

interface SessionData { userId: number; authToken: string; username: string; role: string; avatar: string | null; }
interface OnlineUser { userId: number; username: string; role: string; avatar: string | null; online: boolean; }
interface AccountDirectoryEntry { userId: number; username: string; role: string; avatar: string | null; }
interface ChatMessage { id: number; userId: number | null; user: string; text: string; userRole: string; userAvatar: string | null; createdAt: string; }
interface PrivateMessage { id: number; fromUserId: number | null; toUserId: number | null; fromUser: string; toUser: string; text: string; createdAt: string; readAt: string | null; }
interface BannedUserEntry { userId: number; username: string; bannedBy: string; bannedAt: string; avatar: string | null; }
interface FriendEntry { userId: number; username: string; avatar: string | null; }
interface FriendRequestEntry { id: number; fromUserId: number | null; toUserId: number | null; fromUser: string; toUser: string; status: string; fromAvatar: string | null; createdAt: string; }
interface PromotionRequestEntry { id: number; fromUserId: number | null; toUserId: number | null; fromUser: string; toUser: string; room: string; status: string; fromAvatar: string | null; createdAt: string; }
interface ConfirmAction { title: string; description: React.ReactNode; onConfirm: () => void; }
interface UserProfile { userId: number; username: string; avatar: string | null; coverImage: string | null; accountCode: string; role: string; createdAt: string; friends: FriendEntry[]; }
interface GameState {
  opponentUserId: number; opponent: string; opponentAvatar: string | null;
  p1: number; p1Name: string; p2: number; p2Name: string;
  score1: number; score2: number;
  currentTurn: number; lastRoll: number | null; winner: number | null; winnerName: string | null;
}

function saveSession(d: SessionData) { localStorage.setItem(SESSION_KEY, JSON.stringify(d)); }
function loadSession(): SessionData | null {
  try {
    const r = localStorage.getItem(SESSION_KEY);
    if (!r) return null;
    const parsed = JSON.parse(r) as Partial<SessionData>;
    if (!Number.isSafeInteger(parsed.userId) || !parsed.authToken || !parsed.username) {
      localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return parsed as SessionData;
  } catch { return null; }
}
function clearSession() { localStorage.removeItem(SESSION_KEY); }
function loadIgnored(): Set<number> {
  try {
    const r = localStorage.getItem(IGNORED_KEY);
    return r ? new Set((JSON.parse(r) as unknown[]).filter((id): id is number => Number.isSafeInteger(id))) : new Set();
  } catch { return new Set(); }
}
function saveIgnored(s: Set<number>) { localStorage.setItem(IGNORED_KEY, JSON.stringify([...s])); }

function resolveCoverUrl(path: string | null): string | null {
  if (!path) return null;
  if (/^(https?:|data:|blob:)/i.test(path)) return path;
  return `/api/storage${path.startsWith("/") ? path : `/${path}`}`;
}

// ─── Image helpers ────────────────────────────────────────────────────────────
function resizeImageToBase64(file: File, size = 256, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const cropSize = Math.min(img.naturalWidth, img.naturalHeight);
      const cropX = (img.naturalWidth - cropSize) / 2;
      const cropY = (img.naturalHeight - cropSize) / 2;
      canvas.getContext("2d")!.drawImage(img, cropX, cropY, cropSize, cropSize, 0, 0, size, size);
      URL.revokeObjectURL(objectUrl);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("تعذر فتح الصورة"));
    };
    img.src = objectUrl;
  });
}

function formatAccountDate(value: string): string {
  const match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) return `${match[1]}/${Number(match[2])}/${Number(match[3])}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function extractYouTubeId(text: string): string | null {
  const m = text.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}
function extractTikTokId(text: string): string | null {
  const m = text.match(/tiktok\.com\/@[\w.]+\/video\/(\d+)/);
  return m ? m[1] : null;
}

// ─── Avatar ───────────────────────────────────────────────────────────────────
function Avatar({ src, username, userId, onClick }: {
  src: string | null; username: string; userId?: number; onClick?: () => void;
}) {
  const image = <img src={src || DEFAULT_AVATAR} alt={username}
    className="h-11 w-11 flex-none overflow-hidden rounded-md object-cover ring-1 ring-border/70" />;

  if (!onClick) return image;
  return (
    <button type="button" data-testid={userId != null ? `button-avatar-profile-${userId}` : "button-avatar-profile"}
      onClick={onClick} aria-label={`فتح ملف ${username}`}
      className="h-11 w-11 flex-none rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
      {image}
    </button>
  );
}

// ─── RoleStar ────────────────────────────────────────────────────────────────
function RoleStar({ role }: { role: string }) {
  if (role === "owner") return <span className="text-red-500 text-[11px] leading-none select-none" title="مالك">★</span>;
  if (role === "admin") return <span className="text-yellow-400 text-[11px] leading-none select-none" title="ادمن">★</span>;
  return null;
}

// ─── ActionTile ──────────────────────────────────────────────────────────────
function ActionTile({ label, onClick, disabled }: { label: string; onClick?: () => void; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick}
      className={`rounded-md px-2 py-2 text-xs font-medium text-center transition-colors border select-none
        ${disabled ? "bg-secondary/30 border-border/10 text-muted-foreground/50 cursor-not-allowed"
          : "bg-secondary border-border text-foreground hover:bg-primary/10 hover:text-primary cursor-pointer"}`}>
      {label}
    </button>
  );
}

// ─── DmTime ──────────────────────────────────────────────────────────────────
function DmTime({ ts }: { ts: string }) {
  const d = new Date(ts);
  const str = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Riyadh" })
    .replace(/\s?(AM|PM)$/i, "");
  return <span className="text-[10px] font-bold text-muted-foreground/60 select-none tabular-nums">{str}</span>;
}

// ─── YouTube embed ───────────────────────────────────────────────────────────
function YouTubeEmbed({ videoId, onExpand }: { videoId: string; onExpand: () => void }) {
  return (
    <button type="button" onClick={onExpand}
      className="relative block overflow-hidden border border-border/40 mt-1.5 group bg-black"
      style={{ width: 160, height: 96 }}>
      <img src={`https://img.youtube.com/vi/${videoId}/mqdefault.jpg`} alt="YouTube"
        className="absolute inset-0 w-full h-full object-cover opacity-70" />
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="w-9 h-9 bg-red-600/90 rounded-full flex items-center justify-center group-hover:bg-red-500 transition-colors">
          <svg viewBox="0 0 24 24" fill="white" className="w-4 h-4 ml-0.5"><path d="M8 5v14l11-7z" /></svg>
        </div>
      </div>
    </button>
  );
}

// ─── TikTok embed ─────────────────────────────────────────────────────────────
function TikTokEmbed({ videoId, onExpand }: { videoId: string; onExpand: () => void }) {
  return (
    <button type="button" onClick={onExpand}
      className="relative block overflow-hidden border border-border/40 mt-1.5 group bg-black"
      style={{ width: 90, height: 150 }}>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
        <svg viewBox="0 0 24 24" className="w-8 h-8 fill-white"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1V9.01a6.33 6.33 0 0 0-.79-.05 6.34 6.34 0 0 0-6.34 6.34 6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.33-6.34V8.69a8.18 8.18 0 0 0 4.79 1.54V6.78a4.85 4.85 0 0 1-1.02-.09z" /></svg>
        <span className="text-[9px] text-white/70 font-medium">TikTok</span>
      </div>
      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity bg-black/40">
        <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center">
          <svg viewBox="0 0 24 24" fill="white" className="w-4 h-4 ml-0.5"><path d="M8 5v14l11-7z" /></svg>
        </div>
      </div>
    </button>
  );
}

// ─── Video modal ─────────────────────────────────────────────────────────────
function VideoModal({ type, videoId, onClose }: { type: "youtube" | "tiktok"; videoId: string; onClose: () => void }) {
  const src = type === "youtube"
    ? `https://www.youtube.com/embed/${videoId}?autoplay=1`
    : `https://www.tiktok.com/embed/v2/${videoId}`;
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center pointer-events-none">
      <div className="relative pointer-events-auto">
        <button type="button" onClick={onClose}
          className="absolute -top-8 left-0 text-white/90 hover:text-white p-1 z-10 bg-black/60 hover:bg-black/80 transition-colors">
          <X className="w-5 h-5" />
        </button>
        {type === "youtube" ? (
          <iframe src={src} allow="autoplay; fullscreen"
            style={{ width: "min(680px, 96vw)", height: "min(408px, 57.6vw)", display: "block", border: "none" }} />
        ) : (
          <iframe src={src}
            style={{ width: "min(270px, 92vw)", height: "min(450px, 85vh)", display: "block", border: "none" }}
            allow="autoplay; fullscreen" />
        )}
      </div>
    </div>
  );
}

// ─── Network error overlay ───────────────────────────────────────────────────
function NetworkError() {
  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center">
      <div className="absolute inset-0 bg-black/55" />
      <span className="relative z-10 -translate-y-10 text-base font-bold text-white tracking-wide">خلل بالشبكة</span>
    </div>
  );
}

// ─── MessageContent ──────────────────────────────────────────────────────────
function MessageContent({ text, onVideoOpen }: { text: string; onVideoOpen: (type: "youtube" | "tiktok", id: string) => void }) {
  const ytId = extractYouTubeId(text);
  const ttId = !ytId ? extractTikTokId(text) : null;
  if (ytId) return <YouTubeEmbed videoId={ytId} onExpand={() => onVideoOpen("youtube", ytId)} />;
  if (ttId) return <TikTokEmbed videoId={ttId} onExpand={() => onVideoOpen("tiktok", ttId)} />;
  return <p className="text-sm text-foreground/90 leading-relaxed break-words font-light">{text}</p>;
}

// ─── ChatApp ─────────────────────────────────────────────────────────────────
function ChatApp() {
  const [session, setSession] = useState<SessionData | null>(loadSession);
  useEffect(() => {
    document.documentElement.dir = "rtl";
    document.documentElement.lang = "ar";
    document.documentElement.classList.remove("dark");
  }, []);
  const handleLogin = (d: SessionData) => { saveSession(d); setSession(d); };
  const handleLogout = () => {
    clearSession();
    const s = getSocket();
    s.emit("logout");
    setTimeout(() => { s.disconnect(); }, 100);
    setSession(null);
  };
  const handleSessionUpdate = (d: Partial<SessionData>) => {
    setSession(prev => { if (!prev) return prev; const u = { ...prev, ...d }; saveSession(u); return u; });
  };
  if (!session) return <LoginScreen onLogin={handleLogin} />;
  return <ChatScreen session={session} onLogout={handleLogout} onSessionUpdate={handleSessionUpdate} />;
}

// ─── LoginScreen ─────────────────────────────────────────────────────────────
function LoginScreen({ onLogin }: { onLogin: (d: SessionData) => void }) {
  const [user, setUser] = useState(""); const [pw, setPw] = useState("");
  const [userErr, setUserErr] = useState(""); const [pwErr, setPwErr] = useState("");
  const { toast } = useToast();
  const loginM = useLogin(); const regM = useRegister();
  const busy = loginM.isPending || regM.isPending;

  const validate = () => {
    const validUsername = isValidAccountField(user.trim());
    const validPassword = isValidAccountField(pw);
    setUserErr(validUsername ? "" : "خطا عاود ثانيا");
    setPwErr(validPassword ? "" : "خطا عاود ثانيا");
    return validUsername && validPassword;
  };

  const doLogin = (e: React.MouseEvent) => {
    e.preventDefault(); if (!validate()) return;
    loginM.mutate({ data: { username: user.trim(), password: pw } }, {
      onSuccess: res => {
        if ((res as any).banned) toast({ variant: "destructive", title: "محظور", description: "تم حظرك من الشات" });
        else if (res.ok && res.username && res.userId && res.authToken) onLogin({
          userId: res.userId, authToken: res.authToken, username: res.username,
          role: res.role ?? "user", avatar: res.avatar ?? null,
        });
        else {
          const reason = (res as any).reason;
          if (reason === "invalid_username") setUserErr("خطا عاود ثانيا");
          if (reason === "invalid_password") setPwErr("خطا عاود ثانيا");
        }
      },
      onError: () => toast({ variant: "destructive", title: "خطأ", description: "حدث خطأ" }),
    });
  };

  const doRegister = (e: React.MouseEvent) => {
    e.preventDefault(); if (!validate()) return;
    regM.mutate({ data: { username: user.trim(), password: pw } }, {
      onSuccess: res => {
        if (res.ok && res.username && res.userId && res.authToken) onLogin({
          userId: res.userId, authToken: res.authToken, username: res.username,
          role: res.role ?? "user", avatar: res.avatar ?? null,
        });
        else toast({ variant: "destructive", title: "خطأ", description: "تعذر إنشاء الحساب" });
      },
      onError: () => toast({ variant: "destructive", title: "خطأ", description: "حدث خطأ" }),
    });
  };

  return (
    <div className="salon-grain relative min-h-[100dvh] w-full overflow-hidden bg-background px-4 py-8">
      <div className="pointer-events-none absolute -left-24 -top-28 h-80 w-80 rounded-full bg-[hsl(var(--clay)/.10)] blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 -right-20 h-96 w-96 rounded-full bg-[hsl(var(--jade)/.11)] blur-3xl" />
      <div className="relative mx-auto grid min-h-[calc(100dvh-4rem)] w-full max-w-5xl grid-cols-1 items-center">
        <div className="mx-auto w-full max-w-md">
          <form className="space-y-5 rounded-2xl border border-border/80 bg-card/95 p-6 shadow-2xl sm:p-9">
            <div className="space-y-1.5">
            <label className="text-sm font-medium text-foreground">اسم المستخدم</label>
            <Input type="text" value={user} onChange={e => {
              const value = e.target.value;
              setUser(value);
              setUserErr(isValidAccountField(value.trim()) ? "" : "خطا عاود ثانيا");
            }}
              className="h-12 rounded-xl border-border bg-background px-4 font-light text-foreground focus-visible:ring-1 focus-visible:ring-primary" dir="rtl"
              />
            {userErr && <p className="text-xs text-red-700">{userErr}</p>}
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">الرمز</label>
              <Input type="password" value={pw} onChange={e => {
              const value = e.target.value;
              setPw(value);
              setPwErr(isValidAccountField(value) ? "" : "خطا عاود ثانيا");
            }}
                className="h-12 rounded-xl border-border bg-background px-4 font-light text-foreground focus-visible:ring-1 focus-visible:ring-primary" dir="rtl"
              />
              {pwErr && <p className="text-xs text-red-700">{pwErr}</p>}
            </div>
            <div className="flex gap-3 pt-2">
              <Button type="button" variant="outline" className="h-12 flex-1 rounded-xl border-border font-medium" onClick={doRegister} disabled={busy}>{regM.isPending ? "جار التسجيل" : "تسجيل جديد"}</Button>
              <Button type="button" className="h-12 flex-1 rounded-xl bg-primary font-medium" onClick={doLogin} disabled={busy}>{loginM.isPending ? "جار الدخول" : "دخول"}</Button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

function RoomLobby({ counts, onEnter, onLogout }: {
  counts: Record<string, number>; onEnter: (room: string) => void; onLogout: () => void;
}) {
  const ordered = [...ROOMS].sort((a, b) => (counts[b.id] ?? 0) - (counts[a.id] ?? 0) || a.id.localeCompare(b.id));
  return (
    <div className="salon-grain room-lobby min-h-[100dvh] w-full bg-background text-foreground" dir="rtl">
      <div className="flex items-center justify-end border-b border-border/70 bg-card/80 px-4 py-2 backdrop-blur">
        <Button variant="ghost" size="sm" onClick={onLogout} className="text-muted-foreground hover:text-foreground">
          <LogOut className="w-4 h-4 ml-1" /> خروج
        </Button>
      </div>
      <main className="mx-auto flex min-h-[calc(100dvh-49px)] max-w-4xl items-center justify-center px-4 py-6 sm:px-8" dir="rtl">
        <div className="w-full -translate-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4">
            {ordered.map(room => (
              <div key={room.id} className="group relative overflow-hidden rounded-md border border-border bg-card p-1 text-center shadow-sm transition duration-300 hover:-translate-y-0.5 hover:shadow-lg">
                <button type="button" data-testid={`button-room-${room.id}`} onClick={() => onEnter(room.id)}
                  className="relative block w-full aspect-[8/5] overflow-hidden rounded-sm bg-secondary focus:outline-none focus:ring-2 focus:ring-primary">
                  <img src={room.image} alt={room.name} className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.025]" />
                  <span className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                  <span className="absolute bottom-3 right-4 text-right text-white">
                    <span data-testid={`text-room-name-${room.id}`} className="block text-xl font-semibold">{room.name}</span>
                  </span>
                  <span data-testid={`text-room-count-${room.id}`} aria-label={`عدد الموجودين ${counts[room.id] ?? 0}`}
                    className="absolute left-3 top-3 rounded-sm bg-black/65 px-2.5 py-1 text-sm font-semibold text-white">
                    {(counts[room.id] ?? 0).toLocaleString("ar-IQ")}
                  </span>
                </button>
              </div>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}

// ─── ChatScreen ───────────────────────────────────────────────────────────────
function ChatScreen({ session, onLogout, onSessionUpdate }: {
  session: SessionData; onLogout: () => void; onSessionUpdate: (d: Partial<SessionData>) => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [users, setUsers] = useState<OnlineUser[]>([]);
  const [ownerLauncherVisible, setOwnerLauncherVisible] = useState(false);
  const [ownerDirectoryOpen, setOwnerDirectoryOpen] = useState(false);
  const [ownerAccounts, setOwnerAccounts] = useState<AccountDirectoryEntry[]>([]);
  const [ownerAccountsLoading, setOwnerAccountsLoading] = useState(false);
  const [ownerAccountsError, setOwnerAccountsError] = useState(false);
  const [currentRoom, setCurrentRoom] = useState<string | null>(null);
  const [roomRole, setRoomRole] = useState(session.role);
  const [roomCounts, setRoomCounts] = useState<Record<string, number>>({ "iraq-1": 0, "iraq-2": 0 });
  const [input, setInput] = useState("");
  const [showUsers, setShowUsers] = useState(false);

  const [friendRequests, setFriendRequests] = useState<FriendRequestEntry[]>([]);
  const [promotionRequests, setPromotionRequests] = useState<PromotionRequestEntry[]>([]);
  const [userMenuTarget, setUserMenuTarget] = useState<OnlineUser | null>(null);
  const [userMenuStep, setUserMenuStep] = useState<"options" | "tiles">("options");
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [bannedListOpen, setBannedListOpen] = useState(false);
  const [bannedUsers, setBannedUsers] = useState<BannedUserEntry[]>([]);

  const [viewingProfile, setViewingProfile] = useState<UserProfile | null>(null);
  const [coverSaving, setCoverSaving] = useState(false);
  const [dmClosedAlert, setDmClosedAlert] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsNewUsername, setSettingsNewUsername] = useState("");
  const [settingsNewPassword, setSettingsNewPassword] = useState("");
  const [settingsUsernameError, setSettingsUsernameError] = useState("");
  const [settingsPasswordError, setSettingsPasswordError] = useState("");

  const [dmPanelOpen, setDmPanelOpen] = useState(false);
  const [activeDM, setActiveDM] = useState<number | null>(null);
  const [privateMsgs, setPrivateMsgs] = useState<Record<string, PrivateMessage[]>>({});
  const [unreadDMs, setUnreadDMs] = useState<Record<string, number>>({});
  const [friends, setFriends] = useState<FriendEntry[]>([]);
  const [dmInput, setDmInput] = useState("");
  const [removeFriendConfirm, setRemoveFriendConfirm] = useState<FriendEntry | null>(null);
  const [dmTyping, setDmTyping] = useState<Record<string, boolean>>({});
  const dmTypingTimer = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const [ignoredUsers, setIgnoredUsers] = useState<Set<number>>(loadIgnored);
  const [ignoreListOpen, setIgnoreListOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  const [incomingGame, setIncomingGame] = useState<{ fromUserId: number; from: string; fromAvatar: string | null } | null>(null);
  const [activeGame, setActiveGame] = useState<GameState | null>(null);
  const [turnTimer, setTurnTimer] = useState(23);
  const turnTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [networkError, setNetworkError] = useState(false);
  const [videoModal, setVideoModal] = useState<{ type: "youtube" | "tiktok"; id: string } | null>(null);
  const [longPressMsg, setLongPressMsg] = useState<number | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ownerTapSeriesRef = useRef<{ time: number; x: number; y: number; count: number } | null>(null);

  const [mutedUsers, setMutedUsers] = useState<Set<number>>(new Set());
  const [forceAddTarget, setForceAddTarget] = useState<number | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const dmScrollRef = useRef<HTMLDivElement>(null);
  const activeDMRef = useRef<number | null>(null);
  const dmPanelRef = useRef(false);
  const sessionRef = useRef(session);
  const updateProfileMutation = useUpdateProfile();
  const requestUploadUrlMutation = useRequestUploadUrl();
  const { toast } = useToast();

  useEffect(() => { activeDMRef.current = activeDM; }, [activeDM]);
  useEffect(() => { dmPanelRef.current = dmPanelOpen; }, [dmPanelOpen]);
  useEffect(() => { sessionRef.current = session; }, [session]);

  useEffect(() => {
    const s = getSocket();
    s.on("connect", () => {
      setNetworkError(false);
      s.emit("join", { authToken: sessionRef.current.authToken });
    });
    s.connect();
    s.on("disconnect", () => setNetworkError(true));
    s.on("connect_error", () => setNetworkError(true));
    s.on("authFailed", () => {
      clearSession();
      s.disconnect();
      toast({ variant: "destructive", title: "انتهت الجلسة", description: "سجل الدخول مجدداً" });
      onLogout();
    });

    s.on("roomEntered", (d: { room: string; role: string; messages: ChatMessage[] }) => {
      setCurrentRoom(d.room); setRoomRole(d.role); setMessages(d.messages); setUsers([]);
    });
    s.on("roomLeft", () => { setCurrentRoom(null); setMessages([]); setUsers([]); setShowUsers(false); });
    s.on("roomCounts", (counts: Record<string, number>) => setRoomCounts(counts));
    s.on("message", (msg: ChatMessage) => setMessages(prev => [...prev, msg]));
    s.on("messageDeleted", (id: number) => setMessages(prev => prev.filter(m => m.id !== id)));
    s.on("users", (usrs: OnlineUser[]) => setUsers(usrs));
    s.on("ownerAccountDirectory", (accounts: AccountDirectoryEntry[]) => {
      setOwnerAccounts(accounts);
      setOwnerAccountsLoading(false);
      setOwnerAccountsError(false);
    });
    s.on("ownerAccountDirectoryError", () => {
      setOwnerAccountsLoading(false);
      setOwnerAccountsError(true);
    });
    s.on("clear", () => setMessages([]));
    s.on("roleUpdated", (d: { role: string; room?: string }) => {
      if (d.room) setRoomRole(d.role);
      if (!d.room) onSessionUpdate({ role: d.role });
    });
    s.on("kicked", () => {
      toast({ variant: "destructive", title: "محظور", description: "تم حظرك من الشات" });
      clearSession(); s.disconnect(); onLogout();
    });
    s.on("bannedList", (list: BannedUserEntry[]) => setBannedUsers(list));
    s.on("loadFriendData", (data: { friends: FriendEntry[]; requests: FriendRequestEntry[]; promotionRequests: PromotionRequestEntry[]; dms: PrivateMessage[] }) => {
      setFriends(data.friends);
      setFriendRequests(data.requests);
      setPromotionRequests(data.promotionRequests);
      const friendSet = new Set(data.friends.map(f => f.userId));
      const grouped: Record<string, PrivateMessage[]> = {};
      const unread: Record<string, number> = {};
      for (const dm of data.dms) {
        const other = dm.fromUserId === session.userId ? dm.toUserId : dm.fromUserId;
        if (other === null) continue;
        if (!friendSet.has(other)) continue;
        const key = String(other);
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push(dm);
        if (dm.toUserId === session.userId && !dm.readAt) {
          unread[key] = (unread[key] ?? 0) + 1;
        }
      }
      setPrivateMsgs(grouped);
      setUnreadDMs(unread);
    });
    s.on("friendRequestReceived", (request: FriendRequestEntry) => {
      setFriendRequests(prev => prev.some(r => r.id === request.id) ? prev : [...prev, request]);
    });
    s.on("friendRequestRemoved", ({ id }: { id: number }) => {
      setFriendRequests(prev => prev.filter(r => r.id !== id));
    });
    s.on("friendAdded", (friend: FriendEntry) => {
      setFriends(prev => prev.some(f => f.userId === friend.userId) ? prev : [...prev, friend]);
    });
    s.on("forceAdded", (d: { userId: number; byUser: string; byAvatar: string | null }) => {
      setFriends(prev => prev.some(f => f.userId === d.userId) ? prev : [...prev, { userId: d.userId, username: d.byUser, avatar: d.byAvatar }]);
    });
    s.on("dm", (dm: PrivateMessage) => {
      const other = dm.fromUserId === session.userId ? dm.toUserId : dm.fromUserId;
      if (other === null) return;
      const key = String(other);
      setPrivateMsgs(prev => ({ ...prev, [key]: [...(prev[key] ?? []), dm] }));
      if (dm.toUserId === session.userId && !(dmPanelRef.current && activeDMRef.current === other)) {
        setUnreadDMs(prev => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
      }
    });
    s.on("friendRemoved", ({ otherUserId }: { otherUserId: number }) => {
      setFriends(prev => prev.filter(f => f.userId !== otherUserId));
      setPrivateMsgs(prev => { const n = { ...prev }; delete n[String(otherUserId)]; return n; });
      setUnreadDMs(prev => { const n = { ...prev }; delete n[String(otherUserId)]; return n; });
      if (activeDMRef.current === otherUserId) setActiveDM(null);
    });
    s.on("dmConversationCleared", ({ withUserId }: { withUserId: number }) => {
      setPrivateMsgs(prev => { const n = { ...prev }; delete n[String(withUserId)]; return n; });
      setUnreadDMs(prev => { const n = { ...prev }; delete n[String(withUserId)]; return n; });
      if (activeDMRef.current === withUserId) setActiveDM(null);
    });
    s.on("promotionRequestReceived", (request: PromotionRequestEntry) => {
      setPromotionRequests(prev => prev.some(r => r.id === request.id) ? prev : [...prev, request]);
    });
    s.on("promotionRequestRemoved", ({ id }: { id: number }) => {
      setPromotionRequests(prev => prev.filter(r => r.id !== id));
    });
    s.on("dmTyping", (d: { fromUserId: number }) => {
      const key = String(d.fromUserId);
      setDmTyping(prev => ({ ...prev, [key]: true }));
      if (dmTypingTimer.current[key]) clearTimeout(dmTypingTimer.current[key]);
      dmTypingTimer.current[key] = setTimeout(() => setDmTyping(prev => ({ ...prev, [key]: false })), 3000);
    });
    s.on("userMuted", (d: { userId: number; username: string }) => {
      setMutedUsers(prev => new Set([...prev, d.userId]));
      setTimeout(() => setMutedUsers(prev => { const n = new Set(prev); n.delete(d.userId); return n; }), 120000);
    });
    s.on("muted", () => {
      toast({ variant: "destructive", title: "أُكتمت", description: "لا تستطيع الإرسال لمدة دقيقتين" });
    });
    s.on("profileData", (data: UserProfile) => {
      setViewingProfile(data);
      setSettingsOpen(false);
      setSettingsNewUsername("");
      setSettingsNewPassword("");
    });
    s.on("profileCoverUpdated", (data: { userId: number; coverImage: string | null }) => {
      setViewingProfile(current => current?.userId === data.userId
        ? { ...current, coverImage: data.coverImage }
        : current);
    });
    s.on("usernameChanged", ({ username }: { username: string }) => {
      onSessionUpdate({ username });
      toast({ title: "تم تغيير الاسم", description: username });
    });
    s.on("passwordChanged", () => {
      toast({ title: "تم تغيير كلمة المرور" });
    });
    s.on("settingsError", (msg: string) => {
      toast({ variant: "destructive", description: msg });
    });
    s.on("gameRequest", (d: { fromUserId: number; from: string; fromAvatar: string | null }) => setIncomingGame(d));
    s.on("gameRequestRejected", (d: { by: string }) => {
      toast({ variant: "destructive", title: "رُفض طلب اللعب", description: `${d.by} رفض اللعب معك` });
    });
    s.on("gameStarted", (d: { opponentUserId: number; opponent: string; opponentAvatar: string | null; p1: number; p1Name: string; p2: number; p2Name: string; score1: number; score2: number; currentTurn: number }) => {
      setActiveGame({
        opponentUserId: d.opponentUserId, opponent: d.opponent, opponentAvatar: d.opponentAvatar,
        p1: d.p1, p1Name: d.p1Name, p2: d.p2, p2Name: d.p2Name,
        score1: d.score1, score2: d.score2, currentTurn: d.currentTurn,
        lastRoll: null, winner: null, winnerName: null,
      });
    });
    s.on("gameTurn", (d: { rollerUserId: number; roll: number; score1: number; score2: number; p1: number; p1Name: string; p2: number; p2Name: string; nextTurn: number; winner: number | null; winnerName: string | null; disconnected?: boolean }) => {
      if (d.disconnected) { setActiveGame(null); return; }
      setActiveGame(prev => {
        if (!prev) return prev;
        return {
          ...prev, score1: d.score1, score2: d.score2, currentTurn: d.nextTurn,
          lastRoll: d.roll || null, winner: d.winner, winnerName: d.winnerName,
        };
      });
      if (d.winner) {
        const won = d.winner === session.userId;
        toast({ title: won ? "فزت!" : "خسرت!", description: `${d.winnerName ?? ""} وصل إلى 100!` });
      }
    });

    return () => {
      s.disconnect();
      ["connect","disconnect","connect_error","authFailed","loadMessages","roomEntered","roomLeft","roomCounts","message","messageDeleted","users","clear",
        "ownerAccountDirectory","ownerAccountDirectoryError",
        "roleUpdated","kicked","bannedList","loadFriendData","friendRequestReceived","friendRequestRemoved","friendAdded",
        "forceAdded","dm","friendRemoved","promotionRequestReceived","promotionRequestRemoved","dmTyping","userMuted","muted",
       "profileData","profileCoverUpdated","usernameChanged","passwordChanged","settingsError",
       "gameRequest","gameRequestRejected","gameStarted","gameTurn"].forEach(e => s.off(e));
    };
  }, []);

  useEffect(() => { scrollRef.current && (scrollRef.current.scrollTop = scrollRef.current.scrollHeight); }, [messages]);
  useEffect(() => { dmScrollRef.current && (dmScrollRef.current.scrollTop = dmScrollRef.current.scrollHeight); }, [privateMsgs, activeDM]);

  useEffect(() => {
    if (!activeGame || activeGame.winner) {
      if (turnTimerRef.current) { clearInterval(turnTimerRef.current); turnTimerRef.current = null; }
      return;
    }
    setTurnTimer(23);
    if (turnTimerRef.current) clearInterval(turnTimerRef.current);
    turnTimerRef.current = setInterval(() => setTurnTimer(p => Math.max(0, p - 1)), 1000);
    return () => { if (turnTimerRef.current) { clearInterval(turnTimerRef.current); turnTimerRef.current = null; } };
  }, [activeGame?.currentTurn, activeGame?.winner]);

  // ─── Handlers ────────────────────────────────────────────────────────────
  const handleSend = (e: FormEvent) => {
    e.preventDefault();
    const txt = limitMessageCharacters(input).trim();
    if (!txt) return;
    getSocket().emit("message", txt);
    setInput("");
  };

  const enterRoom = (room: string) => {
    setMessages([]);
    getSocket().emit("enterRoom", room);
  };
  const leaveRoom = () => getSocket().emit("leaveRoom");

  const handleFriendRequestResponse = (request: FriendRequestEntry, accepted: boolean) => {
    getSocket().emit("respondFriendRequest", { requestId: request.id, accepted });
    setFriendRequests(prev => prev.filter(r => r.id !== request.id));
  };

  const handlePromotionResponse = (request: PromotionRequestEntry, accepted: boolean) => {
    getSocket().emit("respondToPromotion", { id: request.id, accepted });
    setPromotionRequests(prev => prev.filter(r => r.id !== request.id));
  };

  const handleAvatarUpdate = (avatar: string | null) => {
    updateProfileMutation.mutate({ data: { userId: session.userId, authToken: session.authToken, avatar: avatar ?? "" } }, {
      onSuccess: res => {
        if (res.ok) {
          onSessionUpdate({ avatar: res.avatar ?? null });
          getSocket().emit("updateAvatar", avatar);
          setViewingProfile(prev => prev ? { ...prev, avatar: res.avatar ?? null } : prev);
        }
      },
    });
  };

  const handleCoverSave = async (croppedImage: Blob) => {
    setCoverSaving(true);
    try {
      const contentType = croppedImage.type === "image/png" ? "image/png" : "image/jpeg";
      const { uploadURL, objectPath } = await requestUploadUrlMutation.mutateAsync({
        data: {
          authToken: session.authToken,
          name: `profile-cover-${session.userId}.${contentType === "image/png" ? "png" : "jpg"}`,
          size: croppedImage.size,
          contentType,
        },
      });
      const upload = await fetch(uploadURL, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: croppedImage,
      });
      if (!upload.ok) throw new Error("upload failed");
      const acknowledgement = await new Promise<{ ok: boolean; coverImage: string | null }>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error("cover update timed out")), 15000);
        getSocket().emit("updateCoverImage", objectPath, (response: { ok: boolean; coverImage: string | null }) => {
          window.clearTimeout(timer);
          if (response?.ok) resolve(response);
          else reject(new Error("cover update rejected"));
        });
      });
      setViewingProfile(current => current
        ? { ...current, coverImage: acknowledgement.coverImage ?? objectPath }
        : current);
      toast({ title: "تم تحديث غلاف الحساب" });
    } catch {
      toast({ variant: "destructive", title: "تعذر حفظ الغلاف", description: "حاول مرة أخرى بعد قليل" });
      throw new Error("تعذر حفظ الغلاف");
    } finally {
      setCoverSaving(false);
    }
  };

  const toggleOwnerLauncher = () => {
    if (session.role !== "owner") return;
    setOwnerLauncherVisible(visible => !visible);
    setOwnerDirectoryOpen(false);
  };

  const openOwnerDirectory = () => {
    if (session.role !== "owner") return;
    setOwnerLauncherVisible(false);
    setOwnerDirectoryOpen(true);
    setOwnerAccountsLoading(true);
    setOwnerAccountsError(false);
    getSocket().emit("getOwnerAccountDirectory");
  };

  const closeOwnerDirectory = () => {
    setOwnerDirectoryOpen(false);
    if (session.role === "owner") setOwnerLauncherVisible(true);
  };

  const handleOwnerPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (session.role !== "owner") return;
    const target = event.target as HTMLElement;
    if (target.closest("button,input,textarea,select,a,[role='dialog'],[data-owner-directory-overlay]")) {
      ownerTapSeriesRef.current = null;
      return;
    }

    const now = performance.now();
    const previous = ownerTapSeriesRef.current;
    const closeEnough = !!previous && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 32;
    if (previous && now - previous.time < 700 && closeEnough) {
      const count = previous.count + 1;
      if (count === 3) {
        ownerTapSeriesRef.current = null;
        event.preventDefault();
        setOwnerLauncherVisible(true);
        return;
      }
      ownerTapSeriesRef.current = { time: now, x: event.clientX, y: event.clientY, count };
    } else {
      ownerTapSeriesRef.current = { time: now, x: event.clientX, y: event.clientY, count: 1 };
    }
  };

  const openUserMenu = (u: OnlineUser) => {
    if (u.userId === session.userId) {
      getSocket().emit("getProfile", { userId: session.userId });
      return;
    }
    setUserMenuTarget(u);
    setUserMenuStep("options");
    setForceAddTarget(null);
  };

  const openProfile = (userId: number) => {
    getSocket().emit("getProfile", { userId });
    setUserMenuTarget(null);
  };

  const closeMenu = () => { setUserMenuTarget(null); setForceAddTarget(null); };

  const confirm = (action: ConfirmAction) => { setConfirmAction(action); closeMenu(); };

  const handleAddFriend = (toUserId: number) => {
    getSocket().emit("sendFriendRequest", { toUserId });
    toast({ title: "تم إرسال طلب الصداقة" });
    closeMenu();
  };

  const handleForceAdd = (toUserId: number) => {
    getSocket().emit("forceAddFriend", { toUserId });
    if (userMenuTarget) setFriends(prev => prev.some(f => f.userId === toUserId)
      ? prev : [...prev, { userId: toUserId, username: userMenuTarget.username, avatar: userMenuTarget.avatar }]);
    toast({ title: "تمت الإضافة الإجبارية" });
    closeMenu();
    setForceAddTarget(null);
  };

  const enterDM = (friendUserId: number) => {
    setActiveDM(friendUserId);
    setDmPanelOpen(true);
    setUnreadDMs(prev => ({ ...prev, [String(friendUserId)]: 0 }));
    setViewingProfile(null);
  };

  const openDMFromProfile = (targetUserId: number) => {
    if (friends.some(f => f.userId === targetUserId)) {
      enterDM(targetUserId);
    } else {
      setDmClosedAlert(true);
      setTimeout(() => setDmClosedAlert(false), 1000);
    }
  };

  const handleSendDM = (e: FormEvent) => {
    e.preventDefault();
    const txt = limitMessageCharacters(dmInput).trim();
    if (!txt || !activeDM) return;
    getSocket().emit("sendDM", { toUserId: activeDM, text: txt });
    setDmInput("");
  };

  const handleDmTyping = () => {
    if (!activeDM) return;
    getSocket().emit("typingDM", { toUserId: activeDM });
  };

  const handleIgnore = (userId: number, username: string) => {
    setIgnoredUsers(prev => { const n = new Set(prev); n.add(userId); saveIgnored(n); return n; });
    toast({ title: "تم التجاهل", description: `لن ترى رسائل ${username}` });
    closeMenu();
  };

  const handleUnignore = (userId: number) => {
    setIgnoredUsers(prev => { const n = new Set(prev); n.delete(userId); saveIgnored(n); return n; });
  };

  const handleSendGameRequest = (toUserId: number) => {
    getSocket().emit("sendGameRequest", toUserId);
    toast({ title: "طلب لعب" });
    closeMenu();
  };

  const handleMute = (userId: number) => {
    getSocket().emit("muteUser", { userId });
    setMutedUsers(prev => new Set([...prev, userId]));
    setTimeout(() => setMutedUsers(prev => { const n = new Set(prev); n.delete(userId); return n; }), 120000);
    toast({ title: "تم الكتم" });
    closeMenu();
  };

  const handleDeleteMsg = (id: number) => {
    getSocket().emit("deleteMessage", { id });
    setLongPressMsg(null);
  };

  const handleMsgPointerDown = (id: number, isOwn: boolean) => {
    if (!isOwn) return;
    longPressTimer.current = setTimeout(() => setLongPressMsg(id), 500);
  };

  const handleMsgPointerUp = () => {
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
  };

  const handleUsernameClick = (username: string) => {
    setInput(prev => `${username} ${prev}`);
  };

  const handleRefreshPage = () => { window.location.reload(); };

  const handleSettingsSubmit = () => {
    const usernameProvided = settingsNewUsername.length > 0;
    const passwordProvided = settingsNewPassword.length > 0;
    const trimmedUsername = settingsNewUsername.trim();
    const usernameValid = !usernameProvided || (
      isValidAccountField(trimmedUsername)
    );
    const passwordValid = !passwordProvided || isValidAccountField(settingsNewPassword);
    setSettingsUsernameError(usernameValid ? "" : "خطا عاود ثانيا");
    setSettingsPasswordError(passwordValid ? "" : "خطا عاود ثانيا");
    if (!usernameValid || !passwordValid) return;
    if (trimmedUsername) getSocket().emit("changeUsername", { newUsername: trimmedUsername });
    if (passwordProvided) getSocket().emit("changePassword", { newPassword: settingsNewPassword });
    setSettingsOpen(false);
    setSettingsNewUsername("");
    setSettingsNewPassword("");
    setSettingsUsernameError("");
    setSettingsPasswordError("");
  };

  // ─── Derived values ────────────────────────────────────────────────────────
  const totalUnread = Object.values(unreadDMs).reduce((s, n) => s + n, 0);
  const totalNotifications = friendRequests.length + promotionRequests.length;
  const alreadyFriend = (userId: number) => friends.some(f => f.userId === userId);
  const visibleMessages = messages.filter(m => m.userId === null || !ignoredUsers.has(m.userId));
  const sortedUsers = users.filter(u => u.online);

  if (!currentRoom) {
    return <RoomLobby counts={roomCounts} onEnter={enterRoom} onLogout={onLogout} />;
  }

  const t = userMenuTarget;
  const canBanTarget = t && ((roomRole === "owner" && t.role !== "owner") || (roomRole === "admin" && t.role === "user"));
  const canPromoteTarget = t && t.role === "user" && ["owner", "admin"].includes(roomRole);
  const canDemoteTarget = t && t.role === "admin" && roomRole === "owner";
  const canGame = roomRole === "owner";
  const targetIsOwner = t?.role === "owner";

  const myGameScore = activeGame ? (session.userId === activeGame.p1 ? activeGame.score1 : activeGame.score2) : 0;
  const oppGameScore = activeGame ? (session.userId === activeGame.p1 ? activeGame.score2 : activeGame.score1) : 0;

  // Active DM conversations (friends with messages)
  const dmConversations = friends.filter(f => privateMsgs[String(f.userId)]);

  const isOwnProfile = viewingProfile?.userId === session.userId;

  return (
    <div className="salon-grain flex min-h-[100dvh] h-[100dvh] flex-col overflow-hidden bg-background text-foreground"
      onPointerUp={handleOwnerPointerUp}>
      {networkError && <NetworkError />}
      {videoModal && <VideoModal type={videoModal.type} videoId={videoModal.id} onClose={() => setVideoModal(null)} />}

      {session.role === "owner" && ownerLauncherVisible && (
        <motion.button type="button" initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.7 }} onClick={openOwnerDirectory}
          aria-label="فتح قائمة الحسابات"
          className="fixed left-[calc(50%-34px)] top-[42%] z-[360] -translate-y-1/2 bg-transparent px-1 text-[34px] leading-none font-normal text-[#800000] hover:text-[#640000] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#800000]/70"
          title="قائمة الحسابات">†</motion.button>
      )}

      <AnimatePresence>
        {session.role === "owner" && ownerDirectoryOpen && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            data-owner-directory-overlay
            className="fixed inset-0 z-[340] flex items-center justify-center bg-black/65 p-3"
            onMouseDown={event => { if (event.target === event.currentTarget) closeOwnerDirectory(); }}>
            <motion.div initial={{ y: 10, scale: 0.98 }} animate={{ y: 0, scale: 1 }} exit={{ y: 8, scale: 0.98 }}
              role="dialog" aria-modal="true" aria-label="حسابات المستخدمين"
              className="relative flex max-h-[82dvh] w-full max-w-md flex-col overflow-hidden border border-white/20 shadow-2xl"
              style={{
                backgroundImage: "linear-gradient(rgba(0, 0, 0, 0.48), rgba(0, 0, 0, 0.48)), url('/owner-accounts-bg.jpg')",
                backgroundSize: "cover",
                backgroundPosition: "center",
              }}>
              <div className="relative flex items-center justify-end border-b border-white/20 bg-black/30 px-4 py-3" dir="rtl">
                <button type="button" onClick={closeOwnerDirectory}
                  aria-label="إغلاق" className="rounded p-1 text-white/80 hover:bg-white/10 hover:text-white">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="relative min-h-0 flex-1 overflow-y-auto p-3" dir="rtl" aria-live="polite">
                {ownerAccountsLoading && <p className="py-8 text-center text-sm font-light text-white">جار التحميل</p>}
                {ownerAccountsError && <p className="py-8 text-center text-sm font-light text-red-300">تعذر تحميل الحسابات. حاول مرة أخرى.</p>}
                {!ownerAccountsLoading && !ownerAccountsError && ownerAccounts.length === 0 && (
                  <p className="py-8 text-center text-sm font-light text-white/80">لا توجد حسابات</p>
                )}
                {!ownerAccountsLoading && !ownerAccountsError && ownerAccounts.map(account => (
                  <div key={account.userId} className="flex items-center gap-2 border-b border-white/10 px-2 py-2 last:border-b-0">
                    <Avatar src={account.avatar} username={account.username} userId={account.userId}
                      onClick={() => { closeOwnerDirectory(); openProfile(account.userId); }} />
                    <span className="account-name text-sm font-light leading-relaxed text-white" dir="auto">{account.username}</span>
                  </div>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* DM closed alert */}
      {dmClosedAlert && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[500] bg-red-600 text-white text-sm font-medium px-4 py-2 rounded-lg shadow-lg">
          المحادثة مغلقة.
        </div>
      )}

      {/* ── Header ── */}
      <header className="z-10 flex h-16 flex-none items-center justify-between border-b border-border/70 bg-card/90 px-3 backdrop-blur sm:px-5">
        <div className="hidden items-center gap-3 sm:flex">
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-primary text-xs font-bold text-primary-foreground">ب</span>
          <div><p className="text-[10px] text-muted-foreground">مجلس {ROOMS.find(room => room.id === currentRoom)?.name}</p></div>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => setIgnoreListOpen(true)}
            className="text-muted-foreground hover:text-foreground p-2 rounded-md hover:bg-secondary transition-colors">
            <EyeOff className="w-4 h-4" />
          </button>
          <button type="button" onClick={() => setNotificationsOpen(true)}
            className="relative rounded-xl p-2 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            aria-label="الطلبات">
            <Bell className="w-4 h-4" />
            {totalNotifications > 0 && (
              <span className="absolute -top-0.5 -right-0.5 bg-red-500 text-white text-[9px] font-bold rounded-full min-w-[14px] h-[14px] flex items-center justify-center px-0.5">
                {totalNotifications > 9 ? "9+" : totalNotifications}
              </span>
            )}
          </button>
          <button type="button" onClick={() => getSocket().emit("getProfile", { userId: session.userId })}
            className="flex items-center gap-2 rounded-xl px-2 py-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
            <Avatar src={session.avatar} username={session.username} userId={session.userId} />
            <span className="hidden sm:inline-block text-sm font-light">{session.username}</span>
          </button>
          <button type="button" onClick={() => { setDmPanelOpen(true); setActiveDM(null); }}
            className="relative rounded-xl p-2 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
            <Mail className="w-4 h-4" />
            {totalUnread > 0 && (
              <span className="absolute -top-0.5 -right-0.5 bg-red-500 text-white text-[9px] font-bold rounded-full min-w-[14px] h-[14px] flex items-center justify-center px-0.5">
                {totalUnread > 9 ? "9+" : totalUnread}
              </span>
            )}
          </button>
          <Button variant={showUsers ? "default" : "secondary"} size="sm"
            onClick={() => setShowUsers(!showUsers)} className="h-9 gap-1 rounded-xl px-3 text-sm font-medium">
            <Users className="w-3.5 h-3.5" />
            <span>{sortedUsers.filter(u => u.online).length}</span>
          </Button>
          <Button variant="ghost" size="sm" onClick={showUsers ? leaveRoom : onLogout} className="h-9 rounded-xl px-2 text-muted-foreground hover:text-foreground">
            <LogOut className="w-4 h-4" />
          </Button>
        </div>
      </header>

      {/* ── Main ── */}
      <div className="flex-1 flex overflow-hidden min-h-0 relative">
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          {/* Messages */}
          <div ref={scrollRef}
            className="flex-1 min-h-0 overflow-y-auto bg-background/50"
            style={{
              backgroundImage: "linear-gradient(rgba(248, 246, 240, 0.94), rgba(248, 246, 240, 0.94)), url('/chat-room-bg.jpg')",
              backgroundSize: "cover",
              backgroundPosition: "center top",
              backgroundRepeat: "no-repeat",
              backgroundAttachment: "local",
            }}
            onClick={() => { if (longPressMsg !== null) setLongPressMsg(null); }}>
            {visibleMessages.length === 0 && (
              <div className="h-full flex items-center justify-center text-muted-foreground text-sm font-light">لا توجد رسائل حالياً</div>
            )}
            <AnimatePresence initial={false}>
              {visibleMessages.map(msg => {
                const isOwnMsg = msg.userId === session.userId;
                return (
                  <motion.div key={msg.id} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
                    className="room-message relative flex items-start gap-3 border-b px-3 py-3 transition-colors"
                    onPointerDown={() => handleMsgPointerDown(msg.id, isOwnMsg)}
                    onPointerUp={handleMsgPointerUp}
                    onPointerLeave={handleMsgPointerUp}>
                     <button type="button" onClick={() => msg.userId && openProfile(msg.userId)} className="shrink-0 self-start">
                        <Avatar src={msg.userAvatar} username={msg.user} userId={msg.userId ?? undefined} />
                     </button>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
                        <button type="button"
                          onClick={() => handleUsernameClick(msg.user)}
                          className="account-name text-sm font-light text-foreground hover:underline underline-offset-2 leading-relaxed">
                          {msg.user}
                        </button>
                        <RoleStar role={msg.userRole} />
                      </div>
                      <MessageContent text={msg.text} onVideoOpen={(type, id) => setVideoModal({ type, id })} />
                    </div>
                    {longPressMsg === msg.id && isOwnMsg && (
                      <div className="absolute top-1 left-3 z-20">
                        <button type="button" onClick={() => handleDeleteMsg(msg.id)}
                          className="px-3 py-1 text-xs font-medium bg-red-600 text-white rounded-md shadow-lg hover:bg-red-700 transition-colors">
                          ازالة
                        </button>
                      </div>
                    )}
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>

          {/* Input bar */}
          <div className="flex-none p-2.5 bg-card border-t border-border">
            <div className="flex gap-2 w-full">
              <button type="button" onClick={(e) => { e.preventDefault(); setClearConfirmOpen(true); }}
                className="h-10 w-10 shrink-0 flex items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:text-red-400 hover:border-red-400 transition-colors">
                <Trash2 className="w-4 h-4" />
              </button>
              <form onSubmit={handleSend} className="flex flex-1 gap-2">
                <Input value={input} onChange={e => setInput(limitMessageCharacters(e.target.value))}
                  placeholder="اكتب رسالتك.."
                  className="flex-1 h-10 bg-background border-border text-sm font-light focus-visible:ring-0 focus-visible:border-primary/60" dir="rtl"
                  />
                <Button type="submit" size="icon" className="h-10 w-10 shrink-0"><Send className="w-4 h-4" /></Button>
              </form>
            </div>
          </div>
        </div>

        {/* ── Users sidebar (overlay) ── */}
        <AnimatePresence>
          {showUsers && (
            <motion.div
              initial={{ x: -220, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: -220, opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="absolute left-0 top-0 bottom-[11%] sm:bottom-0 z-20 bg-card border-r border-border overflow-y-auto shadow-xl"
              style={{ width: 200 }}>
              <div className="p-3">
                <h3 className="font-medium text-foreground mb-3 border-b border-border pb-2 text-xs text-muted-foreground tracking-widest">
                  المتواجدين {sortedUsers.filter(u => u.online).length}
                </h3>
                <ul className="space-y-0.5">
                  {sortedUsers.map((u, i) => (
                    <li key={u.userId}
                      className={`flex items-center gap-2 cursor-pointer rounded-md px-1.5 py-1 hover:bg-secondary/50 transition-colors ${!u.online ? "opacity-40" : ""}`}
                      onClick={() => openUserMenu(u)}>
                       <button type="button" onClick={e => { e.stopPropagation(); openProfile(u.userId); }} className="shrink-0">
                         <Avatar src={u.avatar} username={u.username} userId={u.userId} />
                       </button>
                      <div className="flex flex-col min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                            <span className="account-name text-sm font-light text-foreground truncate">{u.username}</span>
                          <RoleStar role={u.role} />
                            {mutedUsers.has(u.userId) && <span className="text-[9px] text-red-700">مكتوم</span>}
                           {u.userId === session.userId && <span className="text-muted-foreground text-[9px]">أنت</span>}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* ── Clear messages confirm ── */}
      <AlertDialog open={clearConfirmOpen} onOpenChange={v => { if (!v) setClearConfirmOpen(false); }}>
        <AlertDialogContent className="bg-card border-border text-foreground" dir="rtl">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-medium">حذف الرسائل</AlertDialogTitle>
            <AlertDialogDescription className="text-muted-foreground font-light">هل تريد حذف جميع رسائل الغرفة؟</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row-reverse gap-2">
            <AlertDialogAction onClick={() => { getSocket().emit("clear"); setClearConfirmOpen(false); }}
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground">نعم</AlertDialogAction>
            <AlertDialogCancel onClick={() => setClearConfirmOpen(false)} className="bg-secondary border-border text-foreground">لا</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Requests bell ── */}
      <Dialog open={notificationsOpen} onOpenChange={setNotificationsOpen}>
        <DialogContent className="bg-card border-border text-foreground max-w-sm" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-medium">الطلبات</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-2 max-h-80 overflow-y-auto">
            {friendRequests.length === 0 && promotionRequests.length === 0 && (
            <p className="text-muted-foreground text-sm text-center py-6">لا توجد طلبات</p>
            )}
            {friendRequests.map(request => (
              <div key={`friend-${request.id}`} className="flex items-center gap-2 p-2 rounded-md bg-background">
                <button type="button" onClick={() => request.fromUserId && openProfile(request.fromUserId)} className="shrink-0">
                  <Avatar src={request.fromAvatar} username={request.fromUser} userId={request.fromUserId ?? undefined} />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-light truncate">{request.fromUser}</p>
                  <p className="text-xs text-muted-foreground">ارسل لك طلب صداقه</p>
                </div>
                <div className="flex gap-1 shrink-0" dir="rtl">
                  <button type="button" onClick={() => handleFriendRequestResponse(request, true)}
                    className="text-[11px] px-2 py-1 rounded bg-primary text-primary-foreground">اوافق</button>
                  <button type="button" onClick={() => handleFriendRequestResponse(request, false)}
                    className="text-[11px] px-2 py-1 rounded bg-secondary text-foreground">لا اوافق</button>
                </div>
              </div>
            ))}
            {promotionRequests.map(request => (
              <div key={`promotion-${request.id}`} className="flex items-center gap-2 p-2 rounded-md bg-background">
                <button type="button" onClick={() => request.fromUserId && openProfile(request.fromUserId)} className="shrink-0">
                  <Avatar src={request.fromAvatar} username={request.fromUser} userId={request.fromUserId ?? undefined} />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-light truncate">{request.fromUser}</p>
                  <p className="text-xs text-muted-foreground">ارسل لك طلب ترقيه</p>
                </div>
                <div className="flex gap-1 shrink-0" dir="rtl">
                  <button type="button" onClick={() => handlePromotionResponse(request, true)}
                    className="text-[11px] px-2 py-1 rounded bg-primary text-primary-foreground">اوافق</button>
                  <button type="button" onClick={() => handlePromotionResponse(request, false)}
                    className="text-[11px] px-2 py-1 rounded bg-secondary text-foreground">لا اوافق</button>
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Two-step user menu ── */}
      {t && (
        <Dialog open onOpenChange={v => { if (!v) { closeMenu(); } }}>
          <DialogContent className="bg-card border-border text-foreground max-w-[260px]" dir="rtl">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 font-medium text-sm">
                <Avatar src={t.avatar} username={t.username} userId={t.userId}
                  onClick={() => { closeMenu(); openProfile(t.userId); }} />
                <span>{t.username}</span>
                <RoleStar role={t.role} />
              </DialogTitle>
            </DialogHeader>

            {userMenuStep === "options" && (
              <div className="flex flex-col gap-2 py-1">
                <button type="button"
                  onClick={() => openProfile(t.userId)}
                  className="w-full text-right text-sm font-medium px-3 py-2.5 rounded-lg bg-secondary border border-border text-foreground hover:bg-primary/10 hover:text-primary transition-colors">
                  حساب المستخدم
                </button>
                <button type="button"
                  onClick={() => setUserMenuStep("tiles")}
                  className="w-full text-right text-sm font-medium px-3 py-2.5 rounded-lg bg-secondary border border-border text-foreground hover:bg-primary/10 hover:text-primary transition-colors">
                  الميزات
                </button>
              </div>
            )}

            {userMenuStep === "tiles" && (
              <>
                {forceAddTarget && roomRole === "owner" && (
                  <div className="flex flex-col gap-2 py-1">
                    <p className="text-xs text-muted-foreground text-center font-light mb-1">اختر نوع الإضافة</p>
                    <div className="grid grid-cols-2 gap-2">
                      <ActionTile label="اجباري" onClick={() => handleForceAdd(forceAddTarget)} />
                      <ActionTile label="اختياري" onClick={() => { handleAddFriend(forceAddTarget); setForceAddTarget(null); }} />
                    </div>
                    <button type="button" onClick={() => setForceAddTarget(null)}
                      className="text-xs text-muted-foreground hover:text-foreground text-center py-1">رجوع</button>
                  </div>
                )}

                {!forceAddTarget && (
                  <div className="grid grid-cols-3 gap-1.5 py-1">
                    {canPromoteTarget && (
                      <ActionTile label="ادمن"
                        onClick={() => confirm({ title: "ترقية ادمن", description: <span className="font-light">ترقية <b>{t.username}</b> إلى ادمن؟</span>, onConfirm: () => getSocket().emit("offerPromotion", t.userId) })} />
                    )}
                    {roomRole === "owner" && (
                      <ActionTile label="اسحب الترقيه" disabled={!canDemoteTarget}
                        onClick={canDemoteTarget ? () => confirm({ title: "اسحب الترقيه", description: <span className="font-light">سحب رتبة الادمن من <b>{t.username}</b>؟</span>, onConfirm: () => getSocket().emit("revokeAdmin", t.userId) }) : undefined} />
                    )}
                    {canBanTarget && (
                      <ActionTile label="حظر"
                        onClick={() => confirm({ title: "حظر مستخدم", description: <span className="font-light">حظر <b>{t.username}</b>؟</span>, onConfirm: () => getSocket().emit("banUser", t.userId) })} />
                    )}
                    {["owner", "admin"].includes(roomRole) && (
                      <ActionTile label="فك الحظر"
                        onClick={() => { getSocket().emit("getBannedList"); setBannedListOpen(true); closeMenu(); }} />
                    )}
                    {!targetIsOwner && (
                      !alreadyFriend(t.userId)
                        ? <ActionTile label="اضافة صديق" onClick={() => {
                            if (roomRole === "owner") setForceAddTarget(t.userId);
                            else handleAddFriend(t.userId);
                          }} />
                        : <ActionTile label="أصدقاء ✓" disabled />
                    )}
                    {!ignoredUsers.has(t.userId)
                      ? <ActionTile label="تجاهل المستخدم" onClick={() => handleIgnore(t.userId, t.username)} />
                      : <ActionTile label="إلغاء تجاهل" onClick={() => { handleUnignore(t.userId); closeMenu(); }} />
                    }
                    {canGame && t.userId !== session.userId && (
                         <ActionTile label="لعبة الزار" disabled={!!activeGame}
                         onClick={() => handleSendGameRequest(t.userId)} />
                    )}
                    {roomRole === "owner" && t.role !== "owner" && (
                      <ActionTile label="اكتم" onClick={() => handleMute(t.userId)} />
                    )}
                  </div>
                )}
              </>
            )}
          </DialogContent>
        </Dialog>
      )}

      {/* ── Confirm dialog ── */}
      {confirmAction && (
        <AlertDialog open onOpenChange={v => { if (!v) setConfirmAction(null); }}>
          <AlertDialogContent className="bg-card border-border text-foreground" dir="rtl">
            <AlertDialogHeader>
              <AlertDialogTitle className="font-medium">{confirmAction.title}</AlertDialogTitle>
              <AlertDialogDescription className="text-muted-foreground font-light">{confirmAction.description}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-row-reverse gap-2">
              <AlertDialogAction onClick={() => { confirmAction.onConfirm(); setConfirmAction(null); }} className="bg-primary text-primary-foreground">نعم</AlertDialogAction>
              <AlertDialogCancel onClick={() => setConfirmAction(null)} className="bg-secondary border-border text-foreground">لا</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* ── Banned list ── */}
      <Dialog open={bannedListOpen} onOpenChange={setBannedListOpen}>
        <DialogContent className="bg-card border-border text-foreground max-w-sm" dir="rtl">
          <DialogHeader><DialogTitle className="font-medium">المحظورون</DialogTitle></DialogHeader>
          <div className="space-y-2 py-2 max-h-80 overflow-y-auto">
            {bannedUsers.length === 0
              ? <p className="text-muted-foreground text-sm text-center py-4 font-light">لا يوجد محظورون</p>
              : bannedUsers.map(b => (
                <div key={b.userId} className="flex items-center gap-2 p-2 rounded-md bg-background">
                  <Avatar src={b.avatar} username={b.username} userId={b.userId}
                    onClick={() => { setBannedListOpen(false); openProfile(b.userId); }} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-light truncate">{b.username}</p>
                    <p className="text-xs text-muted-foreground font-light">بواسطة {b.bannedBy}</p>
                  </div>
                  <Button size="sm" variant="outline" className="shrink-0 text-xs font-medium"
                    onClick={() => setConfirmAction({ title: "انزع حظر", description: <span className="font-light">رفع الحظر عن <b>{b.username}</b>؟</span>, onConfirm: () => getSocket().emit("unbanUser", b.userId) })}>
                    فك الحظر
                  </Button>
                </div>
              ))
            }
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Profile dialog (own + others) ── */}
      {viewingProfile && (
        <Dialog open onOpenChange={v => { if (!v) { setViewingProfile(null); setSettingsOpen(false); } }}>
          <DialogContent
            className="profile-dialog bg-card border-border text-foreground flex flex-col gap-0 p-0 overflow-hidden"
            style={{ width: "calc(100vw - 1.5rem)", maxWidth: "28rem", height: "82dvh", maxHeight: "82dvh" }}
            dir="rtl">
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white">
              <div className="relative w-full shrink-0">
                <ProfileCover
                  username={viewingProfile.username}
                  src={resolveCoverUrl(viewingProfile.coverImage)}
                  isOwn={isOwnProfile}
                  saving={coverSaving || requestUploadUrlMutation.isPending}
                  onSave={handleCoverSave}
                />
                <div className="profile-identity absolute inset-x-0 bottom-0 flex min-h-[86px] items-end gap-3 px-4 pb-2">
                  <ProfileAvatar
                    profile={viewingProfile}
                    isOwn={isOwnProfile}
                    onAvatarUpdate={handleAvatarUpdate}
                    isPending={updateProfileMutation.isPending}
                    sessionAvatar={session.avatar}
                  />
                  <div className="min-w-0 flex-1 pb-3 text-right text-white">
                    <div className="flex items-center gap-1.5">
                      <span data-testid="text-profile-username" className="truncate text-lg font-semibold">{viewingProfile.username}</span>
                      <RoleStar role={viewingProfile.role} />
                    </div>
                  </div>
                  <div className="absolute left-3 top-3 flex shrink-0 flex-col gap-1.5">
                    {!isOwnProfile && (
                      <button type="button" data-testid="button-profile-dm"
                        onClick={() => openDMFromProfile(viewingProfile.userId)}
                        className="rounded-lg border border-white/25 bg-black/60 px-2.5 py-1.5 text-[11px] font-medium text-white backdrop-blur transition-colors hover:bg-black/80">
                        المحادثة
                      </button>
                    )}
                    {isOwnProfile && (
                      <button type="button" data-testid="button-profile-settings"
                        aria-label="إعدادات الحساب"
                        onClick={() => setSettingsOpen(p => !p)}
                        className="rounded-lg border border-white/25 bg-black/60 px-2.5 py-1.5 text-[11px] font-medium text-white backdrop-blur transition-colors hover:bg-black/80">
                        <Settings className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="profile-empty-body flex-1 px-5 pb-4 pt-4">
                <div className="mx-auto max-w-md" dir="rtl">
                  <div className="flex items-center justify-between gap-4 py-3 text-sm">
                    <span className="text-stone-500">معرف المستخدم:</span>
                    <span data-testid="text-profile-account-code" dir="ltr" className="font-mono font-semibold tracking-[.12em] text-stone-900">
                      {viewingProfile.accountCode}
                    </span>
                  </div>
                  <div className="h-px w-full bg-stone-200" role="separator" />
                  <div className="flex items-center justify-between gap-4 py-3 text-sm">
                    <span className="text-stone-500">تاريخ الحساب:</span>
                    <span data-testid="text-profile-created-at" dir="ltr" className="font-mono font-medium text-stone-900">
                      {formatAccountDate(viewingProfile.createdAt)}
                    </span>
                  </div>
                </div>
                {isOwnProfile && settingsOpen && (
                  <div className="mx-auto max-w-sm space-y-3 rounded-xl border border-stone-200 bg-white p-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-stone-600">تغيير اسمك</label>
                      <Input data-testid="input-settings-username" value={settingsNewUsername}
                        onChange={e => {
                          const value = e.target.value;
                          setSettingsNewUsername(value);
                          setSettingsUsernameError(value && !isValidAccountField(value.trim()) ? "خطا عاود ثانيا" : "");
                        }}
                        placeholder="الاسم الجديد" dir="rtl"
                        className="h-9 border-stone-300 bg-white text-sm text-stone-900 focus-visible:ring-primary" />
                      {settingsUsernameError && <p className="text-xs text-red-700">{settingsUsernameError}</p>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-stone-600">تغيير الرمز</label>
                      <Input data-testid="input-settings-password" value={settingsNewPassword} type="password"
                        onChange={e => {
                          const value = e.target.value;
                          setSettingsNewPassword(value);
                          setSettingsPasswordError(value && !isValidAccountField(value) ? "خطا عاود ثانيا" : "");
                        }}
                        placeholder="كلمة المرور الجديدة" dir="rtl"
                        className="h-9 border-stone-300 bg-white text-sm text-stone-900 focus-visible:ring-primary" />
                      {settingsPasswordError && <p className="text-xs text-red-700">{settingsPasswordError}</p>}
                    </div>
                    <div className="flex gap-2 pt-1">
                      <Button size="sm" data-testid="button-settings-save" className="h-8 flex-1 text-xs font-medium" onClick={handleSettingsSubmit}>موافقة</Button>
                      <Button size="sm" variant="outline" data-testid="button-settings-cancel" className="h-8 flex-1 border-stone-300 text-xs font-medium text-stone-700"
                        onClick={() => {
                          setSettingsOpen(false);
                          setSettingsNewUsername("");
                          setSettingsNewPassword("");
                          setSettingsUsernameError("");
                          setSettingsPasswordError("");
                        }}>الغاء</Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* ── Remove friend confirm ── */}
      {removeFriendConfirm && (
        <AlertDialog open onOpenChange={v => { if (!v) setRemoveFriendConfirm(null); }}>
          <AlertDialogContent className="bg-card border-border text-foreground" dir="rtl">
            <AlertDialogHeader>
              <AlertDialogTitle className="font-medium">الغاء الصديق</AlertDialogTitle>
              <AlertDialogDescription className="text-muted-foreground font-light">هل تريد إلغاء الصداقة مع <b>{removeFriendConfirm.username}</b>؟</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-row-reverse gap-2">
              <AlertDialogAction onClick={() => { getSocket().emit("removeFriend", removeFriendConfirm.userId); setRemoveFriendConfirm(null); }}
                className="bg-destructive hover:bg-destructive/90 text-destructive-foreground">نعم</AlertDialogAction>
              <AlertDialogCancel onClick={() => setRemoveFriendConfirm(null)} className="bg-secondary border-border text-foreground">لا</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* ── Ignore list ── */}
      <Dialog open={ignoreListOpen} onOpenChange={setIgnoreListOpen}>
        <DialogContent className="bg-card border-border text-foreground max-w-sm" dir="rtl">
          <DialogHeader><DialogTitle className="font-medium">قائمة التجاهل</DialogTitle></DialogHeader>
          <div className="space-y-2 py-2 max-h-80 overflow-y-auto">
            {ignoredUsers.size === 0
              ? <p className="text-muted-foreground text-sm text-center py-4 font-light">لا يوجد مستخدمون متجاهلون</p>
              : [...ignoredUsers].map(userId => (
                <div key={userId} className="flex items-center gap-2 p-2 rounded-md bg-background">
                  <span className="flex-1 text-sm font-light">
                    {users.find(u => u.userId === userId)?.username ?? (userId === session.userId ? session.username : userId)}
                  </span>
                  <button type="button" onClick={() => handleUnignore(userId)}
                    className="text-muted-foreground hover:text-foreground p-1 rounded hover:bg-secondary transition-colors">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))
            }
          </div>
        </DialogContent>
      </Dialog>

      {/* ── DM panel (conversations only) ── */}
      <Dialog open={dmPanelOpen} onOpenChange={v => { if (!v) { setDmPanelOpen(false); setActiveDM(null); } }}>
        <DialogContent className="bg-card border-border text-foreground max-w-sm flex flex-col p-0 gap-0 overflow-hidden" style={{ height: "75vh" }} dir="rtl">
          <DialogHeader className="p-3 border-b border-border shrink-0">
            <DialogTitle className="flex items-center gap-2 font-medium text-sm">
              {activeDM ? (
                <>
                  <button type="button" onClick={() => setActiveDM(null)} className="text-muted-foreground hover:text-foreground"><ChevronRight className="w-5 h-5" /></button>
                   <button type="button" onClick={() => openProfile(activeDM)} className="shrink-0">
                     <Avatar src={friends.find(f => f.userId === activeDM)?.avatar ?? null}
                       username={friends.find(f => f.userId === activeDM)?.username ?? ""} userId={activeDM} />
                   </button>
                  <span>{friends.find(f => f.userId === activeDM)?.username}</span>
                  {dmTyping[String(activeDM)] && <span className="text-xs text-muted-foreground font-light">جاري الكتابة..</span>}
                </>
              ) : "المحادثات"}
            </DialogTitle>
          </DialogHeader>

          {activeDM ? (
            <div className="flex flex-col flex-1 overflow-hidden">
              <div ref={dmScrollRef} className="flex-1 overflow-y-auto min-h-0">
                {(privateMsgs[String(activeDM)] ?? []).length === 0 && (
                  <p className="text-muted-foreground text-sm text-center mt-8 font-light">ابدأ المحادثة</p>
                )}
                {(privateMsgs[String(activeDM)] ?? []).map(dm => {
                  const isMe = dm.fromUserId === session.userId;
                  const av = isMe ? session.avatar : friends.find(f => f.userId === dm.fromUserId)?.avatar ?? null;
                  return (
                    <div key={dm.id} className="flex items-start gap-2 px-3 py-2 border-b border-border/20">
                       <button type="button" onClick={() => dm.fromUserId && openProfile(dm.fromUserId)} className="shrink-0 self-start">
                         <Avatar src={av} username={dm.fromUser} userId={dm.fromUserId ?? undefined} />
                       </button>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 mb-0.5">
                          <span className={`font-light text-xs ${isMe ? "text-primary" : "text-muted-foreground"}`}>{dm.fromUser}</span>
                        </div>
                        <div className="flex items-end gap-2 flex-wrap">
                          <MessageContent text={dm.text} onVideoOpen={(type, id) => setVideoModal({ type, id })} />
                          <DmTime ts={dm.createdAt} />
                        </div>
                      </div>
                    </div>
                  );
                })}
                {activeDM && dmTyping[String(activeDM)] && (
                  <div className="px-3 py-2 text-xs text-muted-foreground font-light">جاري الكتابة..</div>
                )}
              </div>
              <form onSubmit={handleSendDM} className="flex gap-2 p-2.5 border-t border-border shrink-0">
                <Input value={dmInput}
                  onChange={e => { setDmInput(limitMessageCharacters(e.target.value)); handleDmTyping(); }}
                  placeholder="رسالة.." dir="rtl"
                  className="flex-1 h-9 bg-background border-border text-sm font-light focus-visible:ring-0 focus-visible:border-primary/60"
                  />
                <Button type="submit" size="icon" className="h-9 w-9 shrink-0"><Send className="w-4 h-4" /></Button>
              </form>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-3">
              {dmConversations.length === 0
                ? <p className="text-muted-foreground text-sm text-center mt-8 font-light">لا توجد محادثات بعد</p>
                : <div className="space-y-0.5">
                    {dmConversations.map(f => {
                      const key = String(f.userId);
                      const msgs = privateMsgs[key] ?? [];
                      const last = msgs[msgs.length - 1];
                      const unread = unreadDMs[key] ?? 0;
                      return (
                        <div key={f.userId} className="flex items-center gap-2 w-full p-2 rounded-md hover:bg-secondary/50 transition-colors">
                          <div className="relative flex-none">
                            <Avatar src={f.avatar} username={f.username} userId={f.userId}
                              onClick={() => openProfile(f.userId)} />
                            {unread > 0 && (
                              <span className="pointer-events-none absolute -right-1 -top-1 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-red-500 px-0.5 text-[9px] font-bold text-white">
                                {unread}
                              </span>
                            )}
                          </div>
                          <button type="button"
                            onClick={() => { setActiveDM(f.userId); setUnreadDMs(prev => ({ ...prev, [key]: 0 })); }}
                            className="flex min-w-0 flex-1 items-center gap-2 text-right">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-sm font-light truncate">{f.username}</span>
                                {last && <DmTime ts={last.createdAt} />}
                              </div>
                              {last && <p className="text-xs text-muted-foreground font-light truncate">{last.text}</p>}
                              {dmTyping[key] && <p className="text-xs text-muted-foreground/60 font-light">جاري الكتابة..</p>}
                            </div>
                          </button>
                          <button type="button"
                            onClick={() => {
                              getSocket().emit("clearDMConversation", { withUserId: f.userId });
                              setPrivateMsgs(prev => { const n = { ...prev }; delete n[key]; return n; });
                              setUnreadDMs(prev => { const n = { ...prev }; delete n[key]; return n; });
                            }}
                            className="flex-none text-muted-foreground hover:text-white p-1 rounded transition-colors">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
              }
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Incoming game request ── */}
      {incomingGame && (
        <AlertDialog open onOpenChange={() => {}}>
          <AlertDialogContent className="bg-card border-border text-foreground" dir="rtl">
            <AlertDialogHeader>
              <AlertDialogDescription className="text-muted-foreground text-sm font-light">
                ارسل لك المستخدم <span className="font-medium text-foreground">{incomingGame.from}</span> للعب معا.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-row-reverse gap-2">
              <AlertDialogAction onClick={() => { getSocket().emit("respondGameRequest", { fromUserId: incomingGame.fromUserId, accepted: true }); setIncomingGame(null); }}
                className="bg-primary text-primary-foreground">نعم</AlertDialogAction>
              <AlertDialogCancel onClick={() => { getSocket().emit("respondGameRequest", { fromUserId: incomingGame.fromUserId, accepted: false }); setIncomingGame(null); }}
                className="bg-secondary border-border text-foreground">لا</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* ── Active game dialog ── */}
      {activeGame && (
        <Dialog open onOpenChange={v => { if (!v) setActiveGame(null); }}>
          <DialogContent className="bg-card border-border text-foreground max-w-sm" dir="rtl">
            <DialogHeader>
              <DialogTitle className="text-center text-sm font-medium">لعبة الزار — أول من يصل لـ 100</DialogTitle>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-3 mt-1">
              <div className={`rounded-xl p-4 text-center transition-all ${activeGame.currentTurn === session.userId && !activeGame.winner ? "bg-primary text-primary-foreground ring-2 ring-primary/50" : "bg-black border border-white/10"}`}>
                <p className="text-xs font-medium mb-1 opacity-80">أنت</p>
                <p className="text-4xl font-semibold">{myGameScore}</p>
                <div className="mt-2 h-1.5 bg-white/20 rounded-full overflow-hidden">
                  <div className="h-full bg-white/70 transition-all duration-700" style={{ width: `${Math.min(myGameScore, 100)}%` }} />
                </div>
              </div>
              <div className={`rounded-xl p-4 text-center transition-all ${activeGame.currentTurn === activeGame.opponentUserId && !activeGame.winner ? "bg-primary text-primary-foreground ring-2 ring-primary/50" : "bg-black border border-white/10"}`}>
                <p className="text-xs font-medium mb-1 opacity-80 truncate">{activeGame.opponent}</p>
                <p className="text-4xl font-semibold">{oppGameScore}</p>
                <div className="mt-2 h-1.5 bg-white/20 rounded-full overflow-hidden">
                  <div className="h-full bg-white/70 transition-all duration-700" style={{ width: `${Math.min(oppGameScore, 100)}%` }} />
                </div>
              </div>
            </div>
            <div className="text-center py-1 min-h-[52px] flex items-center justify-center">
              {activeGame.lastRoll
                ? <span className="text-5xl select-none">{DICE[activeGame.lastRoll]}</span>
                : <span className="text-muted-foreground text-sm font-light">انتظار البداية..</span>
              }
            </div>
            {activeGame.winner ? (
              <div className="text-center space-y-3">
                <p className="text-2xl font-semibold">{activeGame.winner === session.userId ? "فزت!" : "خسرت!"}</p>
                <p className="text-sm text-muted-foreground font-light">{activeGame.winnerName} وصل إلى {activeGame.winner === activeGame.p1 ? activeGame.score1 : activeGame.score2}!</p>
                <Button onClick={() => setActiveGame(null)} className="w-full">إغلاق</Button>
              </div>
            ) : activeGame.currentTurn === session.userId ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
                  <span className="font-light">دورك</span>
                  <span className={`font-medium tabular-nums ${turnTimer <= 5 ? "text-red-400" : "text-primary"}`}>{turnTimer}ث</span>
                </div>
                <div className="w-full h-1 bg-secondary rounded-full overflow-hidden">
                  <div className="h-full bg-primary transition-all duration-1000" style={{ width: `${(turnTimer / 23) * 100}%` }} />
                </div>
                <Button onClick={() => getSocket().emit("rollDice")} className="w-full h-12 text-base font-medium">ابدأ</Button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
                  <span className="font-light">انتظار {activeGame.opponent}..</span>
                  <span className={`font-medium tabular-nums ${turnTimer <= 5 ? "text-red-400" : ""}`}>{turnTimer}ث</span>
                </div>
                <div className="w-full h-1 bg-secondary rounded-full overflow-hidden">
                  <div className="h-full bg-muted-foreground/40 transition-all duration-1000" style={{ width: `${(turnTimer / 23) * 100}%` }} />
                </div>
                <div className="h-12 flex items-center justify-center text-muted-foreground text-sm font-light">
                  انتظار {activeGame.opponent}..
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ─── ProfileAvatar ────────────────────────────────────────────────────────────
function ProfileAvatar({ profile, isOwn, onAvatarUpdate, isPending, sessionAvatar }: {
  profile: UserProfile; isOwn: boolean;
  onAvatarUpdate: (avatar: string | null) => void; isPending: boolean; sessionAvatar: string | null;
}) {
  const [uploading, setUploading] = useState(false);
  const [pickedUrl, setPickedUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [imageReady, setImageReady] = useState(false);
  const [cropError, setCropError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement>(null);
  const cropImageRef = useRef<HTMLImageElement | null>(null);
  const cropOffsetRef = useRef({ x: 0, y: 0 });
  const cropDragRef = useRef<{ x: number; y: number } | null>(null);
  const currentAvatar = isOwn ? (sessionAvatar || DEFAULT_AVATAR) : (profile.avatar || DEFAULT_AVATAR);

  useEffect(() => {
    if (!pickedUrl) {
      cropImageRef.current = null;
      setImageReady(false);
      return;
    }
    const image = new Image();
    image.onload = () => {
      cropImageRef.current = image;
      cropOffsetRef.current = { x: 0, y: 0 };
      setZoom(1);
      setImageReady(true);
    };
    image.onerror = () => {
      setImageReady(false);
      setCropError("تعذر فتح الصورة");
    };
    image.src = pickedUrl;
  }, [pickedUrl]);

  useEffect(() => {
    const canvas = cropCanvasRef.current;
    const image = cropImageRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !image || !context || !imageReady) return;
    const size = 140;
    const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight) * zoom;
    const drawWidth = image.naturalWidth * scale;
    const drawHeight = image.naturalHeight * scale;
    const maxX = Math.max(0, (drawWidth - size) / 2);
    const maxY = Math.max(0, (drawHeight - size) / 2);
    cropOffsetRef.current.x = Math.min(maxX, Math.max(-maxX, cropOffsetRef.current.x));
    cropOffsetRef.current.y = Math.min(maxY, Math.max(-maxY, cropOffsetRef.current.y));
    context.clearRect(0, 0, size, size);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, size, size);
    context.drawImage(
      image,
      (size - drawWidth) / 2 + cropOffsetRef.current.x,
      (size - drawHeight) / 2 + cropOffsetRef.current.y,
      drawWidth,
      drawHeight,
    );
  }, [pickedUrl, zoom, imageReady]);

  useEffect(() => () => {
    if (pickedUrl) URL.revokeObjectURL(pickedUrl);
  }, [pickedUrl]);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCropError("");
    if (!file.type.startsWith("image/")) {
      setCropError("اختر صورة بصيغة مدعومة");
      e.target.value = "";
      return;
    }
    setPickedUrl(previous => {
      if (previous) URL.revokeObjectURL(previous);
      return URL.createObjectURL(file);
    });
    if (fileRef.current) fileRef.current.value = "";
  };

  const moveCrop = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!cropDragRef.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = 140 / bounds.width;
    cropOffsetRef.current.x += (event.clientX - cropDragRef.current.x) * ratio;
    cropOffsetRef.current.y += (event.clientY - cropDragRef.current.y) * ratio;
    cropDragRef.current = { x: event.clientX, y: event.clientY };
    const image = cropImageRef.current;
    const context = cropCanvasRef.current?.getContext("2d");
    if (!image || !context) return;
    const size = 140;
    const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight) * zoom;
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    cropOffsetRef.current.x = Math.min(Math.max(0, (width - size) / 2), Math.max(-Math.max(0, (width - size) / 2), cropOffsetRef.current.x));
    cropOffsetRef.current.y = Math.min(Math.max(0, (height - size) / 2), Math.max(-Math.max(0, (height - size) / 2), cropOffsetRef.current.y));
    context.clearRect(0, 0, size, size);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, size, size);
    context.drawImage(image, (size - width) / 2 + cropOffsetRef.current.x, (size - height) / 2 + cropOffsetRef.current.y, width, height);
  };

  const saveCrop = () => {
    const canvas = cropCanvasRef.current;
    const image = cropImageRef.current;
    if (!canvas || !image || !imageReady || isPending) return;
    const scale = Math.max(140 / image.naturalWidth, 140 / image.naturalHeight) * zoom;
    const sourceSize = 140 / scale;
    const sourceX = (image.naturalWidth - sourceSize) / 2 - cropOffsetRef.current.x / scale;
    const sourceY = (image.naturalHeight - sourceSize) / 2 - cropOffsetRef.current.y / scale;
    const output = document.createElement("canvas");
    output.width = 256;
    output.height = 256;
    const context = output.getContext("2d");
    if (!context) {
      setCropError("تعذر تجهيز الصورة");
      return;
    }
    context.drawImage(image, sourceX, sourceY, sourceSize, sourceSize, 0, 0, 256, 256);
    setUploading(true);
    try {
      onAvatarUpdate(output.toDataURL("image/jpeg", 0.84));
      setPickedUrl(null);
    } catch {
      setCropError("تعذر حفظ الصورة، حاول مرة أخرى");
    } finally {
      setUploading(false);
    }
  };

  if (isOwn) {
    return (
      <div className="relative">
        <input ref={fileRef} data-testid="input-profile-avatar" type="file" accept="image/*" className="sr-only" onChange={handleFile} />
        <button type="button" data-testid="button-profile-avatar-edit" aria-label="تغيير الصورة الشخصية" onClick={() => fileRef.current?.click()} disabled={uploading || isPending}
          className="group relative block h-[70px] w-[70px] rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <img data-testid="img-profile-avatar" src={currentAvatar} alt={profile.username} className="h-[70px] w-[70px] rounded-md border-2 border-white object-cover shadow-lg" />
          <span className="absolute inset-0 flex items-center justify-center rounded-md bg-black/55 text-xs font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">تغيير</span>
        </button>
        {pickedUrl && (
          <div data-testid="panel-profile-avatar-crop" className="absolute right-0 top-[78px] z-[120] w-[min(280px,calc(100vw-3rem))] rounded-xl border border-stone-200 bg-white p-3 text-stone-900 shadow-xl">
            <p className="mb-2 text-xs font-medium text-stone-600">حرّك الصورة لضبط القص</p>
            {imageReady
              ? <canvas ref={cropCanvasRef} width={140} height={140} data-testid="canvas-profile-avatar-crop"
                  className="mx-auto block touch-none cursor-grab rounded-lg border border-stone-200 active:cursor-grabbing"
                  onPointerDown={event => {
                    event.currentTarget.setPointerCapture(event.pointerId);
                    cropDragRef.current = { x: event.clientX, y: event.clientY };
                  }}
                  onPointerMove={moveCrop}
                  onPointerUp={() => { cropDragRef.current = null; }}
                  onPointerCancel={() => { cropDragRef.current = null; }} />
              : <div className="mx-auto h-[140px] w-[140px] animate-pulse rounded-lg bg-stone-100" />}
            <label className="mt-3 flex items-center gap-2 text-xs text-stone-500">
              <span className="shrink-0">التكبير</span>
              <input data-testid="input-profile-avatar-zoom" type="range" min="1" max="3" step="0.01" value={zoom}
                onChange={event => setZoom(Number(event.target.value))} className="min-w-0 flex-1 accent-orange-700" />
            </label>
            {cropError && <p role="alert" className="mt-2 text-xs text-red-700">{cropError}</p>}
            <div className="mt-3 flex gap-2">
              <button type="button" data-testid="button-profile-avatar-cancel" onClick={() => { setPickedUrl(null); setCropError(""); }}
                className="flex-1 rounded-lg border border-stone-300 px-3 py-2 text-xs text-stone-600">إلغاء</button>
              <button type="button" data-testid="button-profile-avatar-save" onClick={saveCrop} disabled={!imageReady || uploading || isPending}
                className="flex-1 rounded-lg bg-[hsl(var(--primary))] px-3 py-2 text-xs font-semibold text-white disabled:opacity-60">
                {uploading || isPending ? "جار الحفظ" : "حفظ الصورة"}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return <img data-testid="img-profile-avatar" src={currentAvatar} alt={profile.username} className="h-[70px] w-[70px] rounded-md border-2 border-white object-cover shadow-lg" />;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ChatApp />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
