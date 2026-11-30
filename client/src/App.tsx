// Voice Hisaab — kirana dukaan ka bolkar chalne wala khata.
//
// Haath-free mode (asal istemaal): dukaan-daar ek baar "Haath-free mode chalu
// karo" dabata hai, phir mobile chhoona nahi padta. App lagatar sunta rehta
// hai — jo bolo ("Ramesh ko 500 ka udhaar diya", "200 ka ghata ho gaya",
// "Suresh ne 300 de diye") wo khud parse hokar khud save ho jata hai, aur app
// bolkar wapas suna deta hai ki kya likha. Bolkar hukum bhi chalte hain:
// "aaj ka hisaab sunao", "Ramesh ka udhaar kitna hai", "galat ho gaya, hatao"
// (pichli entry undo), "band karo". Har naam ka apna khata (column) khud ban
// jata hai — naya graahak aate hi uske naam ki pehli entry se uska khata khul
// jata hai, "Graahak khata" list me aur bolkar poochhne par bhi milta hai.
//
// Mic na chale to neeche wahi hisaab type karke ya haath wale form se ban
// sakta hai (confirm sheet ke saath).

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  SafeAreaTopScrim,
  setFailureNoticeText,
  actionFields,
} from "./shims";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText(
  (_error, message) => `Hisaab save nahi hua — ${message}`,
);

type Entry = ApiResponse<typeof api, "listEntries">["entries"][number];
type Summary = ApiResponse<typeof api, "getSummary">;
type Customer = ApiResponse<typeof api, "listCustomers">["customers"][number];
type EntryType = Entry["type"];

type Draft = {
  type: EntryType;
  amount: string;
  person: string;
  item: string;
};

const TYPE_META: Record<
  EntryType,
  { label: string; short: string; chip: string; sign: string }
> = {
  sale: { label: "Bikri", short: "Bikri", chip: "#166534", sign: "+" },
  credit: { label: "Udhaar diya", short: "Udhaar", chip: "#d97706", sign: "" },
  payment: { label: "Jama (wapas)", short: "Jama", chip: "#166534", sign: "+" },
  expense: { label: "Kharcha", short: "Kharcha", chip: "#b91c1c", sign: "−" },
  loss: { label: "Ghata", short: "Ghata", chip: "#475569", sign: "−" },
};

const EXAMPLES = [
  "Ramesh ko 500 ka udhaar diya, cheeni aur atta",
  "Aaj 1200 ki bikri hui",
  "Suresh ne 300 jama kiye purane udhaar ke",
  "200 ka kharcha hua, subah doodh laaya tha",
  "150 ka ghata ho gaya, doodh kharab ho gaya",
];

function fmtRs(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

const dayKeyFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dayLabelFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const timeFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const todayLabelFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  weekday: "long",
  day: "numeric",
  month: "long",
});

function dayLabel(iso: string, todayKey: string, yesterdayKey: string) {
  const d = new Date(iso);
  const key = dayKeyFmt.format(d);
  if (key === todayKey) return "Aaj";
  if (key === yesterdayKey) return "Kal";
  return dayLabelFmt.format(d);
}

function speakBack(text: string) {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "hi-IN";
    u.rate = 1.02;
    synth.cancel();
    synth.speak(u);
  } catch {
    // Bolkar sunana best-effort hai; na chale to koi baat nahi.
  }
}

// Ek entry ko bolkar sunane layak line me badlo.
function speechFor(
  type: EntryType,
  amount: number,
  person: string | null,
): string {
  const amt = fmtRs(amount);
  switch (type) {
    case "sale":
      return `${amt} ki bikri`;
    case "credit":
      return person
        ? `${person} ko ${amt} udhaar diya`
        : `${amt} udhaar diya`;
    case "payment":
      return person
        ? `${person} ne ${amt} jama kiye`
        : `${amt} jama hue`;
    case "expense":
      return `${amt} ka kharcha`;
    case "loss":
      return `${amt} ka ghata`;
  }
}

function draftSpeech(d: Draft): string {
  return speechFor(
    d.type,
    Number(d.amount) || 0,
    d.person.trim() ? d.person.trim() : null,
  );
}

// --- Bolkar diye jaane wale hukum (voice commands) ---
type VoiceCommand =
  | { kind: "stop" }
  | { kind: "undo" }
  | { kind: "summary" }
  | { kind: "balance"; name: string | null }
  | { kind: "openPerson"; name: string };

// Agar bola hua vaakya hukum hai to use pehchano; hisaab-wala vaakya null
// dega aur parse hokar entry banega. Dhyaan: "Ramesh ko 500 ka udhaar diya"
// hukum NAHI hai (usme "diya" hai) — wo entry hai.
function detectCommand(raw: string, customers: Customer[]): VoiceCommand | null {
  const text = raw.trim();
  const lower = text.toLowerCase();
  if (/(band karo|band kar do|ruk jao|sunna band|chup ho jao)/.test(lower)) {
    return { kind: "stop" };
  }
  if (
    /(hata do|hatao|mita do|galat ho gaya|galti ho gayi|nahi likhna tha|wapas lo|undo)/.test(
      lower,
    )
  ) {
    return { kind: "undo" };
  }
  const matched = customers.find((c) =>
    lower.includes(c.person.toLowerCase()),
  );
  if (/ka khata/.test(lower)) {
    const captured = text.match(/([A-Za-z\u0900-\u097F]+)\s+ka\s+khata/i)?.[1];
    const name = matched?.person ?? captured;
    if (name) return { kind: "openPerson", name };
  }
  const isBalanceQuestion =
    /udhaar/.test(lower) &&
    /(kitna|kitne|baaki|batao)/.test(lower) &&
    !/(diya|de diye|dena|likh|jama kar|jama kiye)/.test(lower);
  if (isBalanceQuestion) {
    return { kind: "balance", name: matched?.person ?? null };
  }
  if (
    /(aaj ka hisaab|hisaab sunao|hisaab batao|aaj ki bikri kitni|aaj ka total)/.test(
      lower,
    )
  ) {
    return { kind: "summary" };
  }
  return null;
}

// --- Web Speech API ke liye halke type ---
type RecognitionResultItem = {
  isFinal: boolean;
  0: { transcript: string };
};
type RecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<RecognitionResultItem>;
};
type RecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: RecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
};

declare global {
  interface Window {
    SpeechRecognition?: new () => RecognitionLike;
    webkitSpeechRecognition?: new () => RecognitionLike;
  }
}

export function App() {
  const queryClient = useQueryClient();

  const entriesQuery = useQuery({
    queryKey: ["entries"],
    queryFn: () => api.listEntries({ limit: 200 }),
  });
  const summaryQuery = useQuery({
    queryKey: ["summary"],
    queryFn: () => api.getSummary({}),
  });
  const customersQuery = useQuery({
    queryKey: ["customers"],
    queryFn: () => api.listCustomers({}),
  });

  // Type karke bhejne wala rasta (haath se / mic na chale to)
  const [transcript, setTranscript] = useState("");
  const [micNote, setMicNote] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  // Haath-free mode ki haalat
  const [handsFree, setHandsFree] = useState(false);
  const [hfStatus, setHfStatus] = useState("");
  const [lastHeard, setLastHeard] = useState("");
  const [heardLive, setHeardLive] = useState("");

  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [draftRaw, setDraftRaw] = useState("");
  const [sheetError, setSheetError] = useState<string | null>(null);

  const [editing, setEditing] = useState<Entry | null>(null);
  const [editDraft, setEditDraft] = useState<Draft | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [showManual, setShowManual] = useState(false);
  const [manual, setManual] = useState<Draft>({
    type: "sale",
    amount: "",
    person: "",
    item: "",
  });
  const [manualError, setManualError] = useState<string | null>(null);

  // Kisi ek graahak ka apna khata khula hai to uska naam
  const [personKhata, setPersonKhata] = useState<string | null>(null);
  const personEntriesQuery = useQuery({
    queryKey: ["personEntries", personKhata],
    queryFn: () => api.listPersonEntries({ person: personKhata ?? "" }),
    enabled: personKhata != null,
  });

  const recognitionRef = useRef<RecognitionLike | null>(null);
  const handsFreeRef = useRef(false);
  const speakingRef = useRef(false);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const lastSavedIdsRef = useRef<number[]>([]);
  const summaryRef = useRef<Summary | undefined>(undefined);
  const customersRef = useRef<Customer[]>([]);
  const entriesRef = useRef<Entry[]>([]);

  const entries = entriesQuery.data?.entries ?? [];
  const summary: Summary | undefined = summaryQuery.data;
  const customers = customersQuery.data?.customers ?? [];
  summaryRef.current = summary;
  customersRef.current = customers;
  entriesRef.current = entries;

  const speechSupported =
    typeof window !== "undefined" &&
    (window.SpeechRecognition != null ||
      window.webkitSpeechRecognition != null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["entries"] });
    void queryClient.invalidateQueries({ queryKey: ["summary"] });
    void queryClient.invalidateQueries({ queryKey: ["customers"] });
    void queryClient.invalidateQueries({ queryKey: ["personEntries"] });
  };

  // Page band ho to mic aur awaaz dono band kar do.
  useEffect(() => {
    return () => {
      handsFreeRef.current = false;
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
      try {
        recognitionRef.current?.stop();
      } catch {
        // band hi karna tha
      }
      try {
        window.speechSynthesis?.cancel();
      } catch {
        // best effort
      }
    };
  }, []);

  const parseMut = useMutation({
    mutationFn: (text: string) => api.parseSpeech({ text }),
    onSuccess: (data, text) => {
      if (data.entries.length === 0) {
        setParseError(
          "Samajh nahi aaya — rakam aur kaam saaf bolo, jaise “Ramesh ko 500 ka udhaar diya”.",
        );
        return;
      }
      setParseError(null);
      setDraftRaw(text);
      setSheetError(null);
      setDrafts(
        data.entries.map((e) => ({
          type: e.type,
          amount: e.amount != null ? String(e.amount) : "",
          person: e.person ?? "",
          item: e.item ?? "",
        })),
      );
    },
    onError: (err) =>
      setParseError(`Parse nahi hua: ${err.message} — dobara koshish karo.`),
  });

  const addMut = useMutation({
    mutationFn: async (payload: { rawText: string; list: Draft[] }) =>
      await api.addEntries({
        rawText: payload.rawText,
        entries: payload.list.map((d) => ({
          type: d.type,
          amount: Number(d.amount),
          person: d.person.trim() ? d.person.trim() : null,
          item: d.item.trim() ? d.item.trim() : null,
        })),
      }),
    onSuccess: (_data, payload) => {
      setDrafts(null);
      setTranscript("");
      invalidate();
      speakBack(
        `Likh liya. ${payload.list.map(draftSpeech).join(", ")}.`,
      );
    },
    onError: (err) => setSheetError(`Save nahi hua: ${err.message}`),
  });

  const updateMut = useMutation({
    mutationFn: async (payload: { id: number; draft: Draft }) =>
      await api.updateEntry({
        id: payload.id,
        type: payload.draft.type,
        amount: Number(payload.draft.amount),
        person: payload.draft.person.trim()
          ? payload.draft.person.trim()
          : null,
        item: payload.draft.item.trim() ? payload.draft.item.trim() : null,
      }),
    onSuccess: () => {
      setEditing(null);
      setEditDraft(null);
      invalidate();
    },
    onError: (err) => setEditError(`Save nahi hua: ${err.message}`),
  });

  const deleteMut = useMutation({
    mutationFn: async (id: number) => await api.deleteEntry({ id }),
    onSuccess: () => {
      setEditing(null);
      setEditDraft(null);
      setConfirmDelete(false);
      invalidate();
    },
    onError: (err) => setEditError(`Hata nahi: ${err.message}`),
  });

  // ---------- Haath-free engine ----------
  // Recognizer lagatar chalta hai; band ho jaye to khud dobara chalu ho jata
  // hai. Bolkar sunate waqt recognizer rok dete hain taaki app apni hi awaaz
  // ko hisaab samajh kar na likh le.

  function startRecognizer() {
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor || !handsFreeRef.current) return;
    const prev = recognitionRef.current;
    if (prev) {
      prev.onend = null;
      try {
        prev.stop();
      } catch {
        // pehle se band tha
      }
      recognitionRef.current = null;
    }
    const rec = new Ctor();
    rec.lang = "hi-IN";
    rec.interimResults = true;
    rec.continuous = true;
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (!r) continue;
        const t = r[0]?.transcript ?? "";
        if (r.isFinal) {
          const said = t.trim();
          if (said) {
            setLastHeard(said);
            setHeardLive("");
            // Ek ke baad ek, line se process karo — do hisaab ek saath na uljhen.
            queueRef.current = queueRef.current
              .then(() => processUtterance(said))
              .catch(() => {});
          }
        } else {
          interim += t;
        }
      }
      if (interim) setHeardLive(interim);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        stopHandsFree();
        setMicNote(
          "Mic ki permission nahi mili — browser se mic allow karo, phir haath-free mode dobara chalu karo.",
        );
      }
    };
    rec.onend = () => {
      if (recognitionRef.current === rec) recognitionRef.current = null;
      if (handsFreeRef.current && !speakingRef.current) {
        if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
        restartTimerRef.current = setTimeout(() => startRecognizer(), 350);
      }
    };
    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {
      // Pehle se chal raha ho to onend khud dobara chalu kar dega.
    }
  }

  function stopHandsFree() {
    handsFreeRef.current = false;
    setHandsFree(false);
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // band hi karna tha
      }
    }
    setHeardLive("");
  }

  // Haath-free mode me bolkar sunana: pehle mic roko (apni awaaz khud na
  // sun le), sunana khatm ho to mic dobara chalu karo.
  function speakHF(text: string) {
    const rec = recognitionRef.current;
    if (rec) {
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // band hi karna tha
      }
      recognitionRef.current = null;
    }
    speakingRef.current = true;
    const done = () => {
      speakingRef.current = false;
      if (handsFreeRef.current) startRecognizer();
    };
    try {
      const synth = window.speechSynthesis;
      if (!synth) {
        done();
        return;
      }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "hi-IN";
      u.rate = 1.05;
      u.onend = done;
      u.onerror = done;
      synth.cancel();
      synth.speak(u);
    } catch {
      done();
    }
  }

  function startHandsFree() {
    if (!speechSupported) {
      setMicNote(
        "Is browser me bolkar likhne ki suvidha nahi hai — Chrome me kholo to haath-free mode chalega. Tab tak neeche likh kar hisaab banao, wahi khata banega.",
      );
      return;
    }
    setMicNote(null);
    handsFreeRef.current = true;
    setHandsFree(true);
    setHfStatus("Sun raha hoon… bolo");
    speakHF(
      "Sunna shuru kar diya. Ab bas bolo, main khud likhta rahunga. Rokne ke liye bolo — band karo.",
    );
  }

  function runCommand(cmd: VoiceCommand) {
    switch (cmd.kind) {
      case "stop": {
        stopHandsFree();
        setHfStatus("Sunna band ho gaya");
        speakBack("Thik hai, sunna band kar diya.");
        break;
      }
      case "undo": {
        const id =
          lastSavedIdsRef.current.pop() ?? entriesRef.current[0]?.id;
        if (id == null) {
          setHfStatus("Hataane ke liye koi hisaab nahi hai");
          speakHF("Hataane ke liye koi hisaab nahi hai.");
          break;
        }
        setHfStatus("Pichla hisaab hata raha hoon…");
        void api
          .deleteEntry({ id })
          .then(() => {
            invalidate();
            setHfStatus("Pichla hisaab hata diya");
            speakHF("Pichla hisaab hata diya.");
          })
          .catch(() => {
            setHfStatus("Hisaab hata nahi paya");
            speakHF("Hisaab hata nahi paya.");
          });
        break;
      }
      case "summary": {
        const s = summaryRef.current;
        if (!s) {
          speakHF("Hisaab abhi load ho raha hai, ek pal ruko.");
          break;
        }
        const line = `Aaj ki bikri ${fmtRs(s.today_sale)}. Kharcha ${fmtRs(s.today_expense)}. Udhaar diya ${fmtRs(s.today_credit)}. Jama hua ${fmtRs(s.today_payment)}. Ghata ${fmtRs(s.today_loss)}. Kul udhaar baaki ${fmtRs(s.outstanding_total)}.`;
        setHfStatus(line);
        speakHF(line);
        break;
      }
      case "balance": {
        const c = cmd.name
          ? customersRef.current.find(
              (x) => x.person.toLowerCase() === cmd.name?.toLowerCase(),
            )
          : undefined;
        if (!c) {
          setHfStatus("Is naam ka khata nahi mila");
          speakHF("Is naam ka koi khata nahi mila.");
          break;
        }
        const line =
          c.balance > 0
            ? `${c.person} ka ${fmtRs(c.balance)} udhaar baaki hai. Kul udhaar ${fmtRs(c.total_credit)}, jama ${fmtRs(c.total_payment)}.`
            : `${c.person} ka koi udhaar baaki nahi hai — khata saaf hai.`;
        setHfStatus(line);
        speakHF(line);
        break;
      }
      case "openPerson": {
        setPersonKhata(cmd.name);
        const c = customersRef.current.find(
          (x) => x.person.toLowerCase() === cmd.name.toLowerCase(),
        );
        if (c) {
          speakHF(
            c.balance > 0
              ? `${c.person} ka khata khol diya. ${fmtRs(c.balance)} udhaar baaki hai.`
              : `${c.person} ka khata khol diya. Koi udhaar baaki nahi hai.`,
          );
        }
        break;
      }
    }
  }

  // Bola hua ek vaakya: pehle hukum hai to wo karo, warna parse karke seedha
  // khata me likh do aur bolkar bata do — koi tap nahi.
  async function processUtterance(text: string) {
    const cmd = detectCommand(text, customersRef.current);
    if (cmd) {
      runCommand(cmd);
      return;
    }
    setHfStatus("Samajh raha hoon…");
    try {
      const data = await api.parseSpeech({ text });
      const valid = data.entries.flatMap((e) => {
        if (e.amount == null || !(e.amount > 0)) return [];
        return [
          { type: e.type, amount: e.amount, person: e.person, item: e.item },
        ];
      });
      if (valid.length === 0) {
        setHfStatus("Samajh nahi aaya — dobara bolo");
        speakHF(
          "Samajh nahi aaya. Rakam aur kaam saaf bolo — jaise, Ramesh ko paanch sau ka udhaar diya.",
        );
        return;
      }
      const res = await api.addEntries({ rawText: text, entries: valid });
      lastSavedIdsRef.current.push(...res.ids);
      invalidate();
      const spoken = valid
        .map((e) => speechFor(e.type, e.amount, e.person))
        .join(", ");
      setHfStatus(`Likh liya — ${spoken}`);
      speakHF(`Likh liya. ${spoken}.`);
    } catch {
      setHfStatus("Hisaab nahi likh paya — dobara bolo");
      speakHF("Hisaab nahi likh paya, dobara bolo.");
    }
  }

  // ---------- Haath se wale raste (confirm sheet) ----------

  function saveDrafts() {
    if (!drafts) return;
    const bad = drafts.some(
      (d) => !(Number(d.amount) > 0) || !Number.isFinite(Number(d.amount)),
    );
    if (bad) {
      setSheetError("Har hisaab me sahi rakam (₹) likho.");
      return;
    }
    setSheetError(null);
    addMut.mutate({ rawText: draftRaw, list: drafts });
  }

  function openEdit(entry: Entry) {
    setEditing(entry);
    setEditDraft({
      type: entry.type,
      amount: String(entry.amount),
      person: entry.person ?? "",
      item: entry.item ?? "",
    });
    setEditError(null);
    setConfirmDelete(false);
  }

  function saveEdit() {
    if (!editing || !editDraft) return;
    if (!(Number(editDraft.amount) > 0)) {
      setEditError("Sahi rakam (₹) likho.");
      return;
    }
    updateMut.mutate({ id: editing.id, draft: editDraft });
  }

  function submitManual() {
    if (!(Number(manual.amount) > 0)) {
      setManualError("Sahi rakam (₹) likho.");
      return;
    }
    setManualError(null);
    setDraftRaw("Haath se likha hisaab");
    setSheetError(null);
    setDrafts([{ ...manual }]);
    setShowManual(false);
    setManual({ type: "sale", amount: "", person: "", item: "" });
  }

  const todayKey = dayKeyFmt.format(new Date());
  const yesterdayKey = dayKeyFmt.format(
    new Date(Date.now() - 24 * 60 * 60 * 1000),
  );
  const groups = useMemo(() => {
    const out: { label: string; rows: Entry[] }[] = [];
    for (const row of entries) {
      const label = dayLabel(row.created_at, todayKey, yesterdayKey);
      const last = out[out.length - 1];
      if (last && last.label === label) last.rows.push(row);
      else out.push({ label, rows: [row] });
    }
    return out;
  }, [entries, todayKey, yesterdayKey]);

  const personCustomer = personKhata
    ? customers.find(
        (c) => c.person.toLowerCase() === personKhata.toLowerCase(),
      )
    : undefined;
  const personEntries = personEntriesQuery.data?.entries ?? [];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      <main className="mx-auto w-full max-w-xl px-4 pb-16">
        {/* Aaj ka hisaab */}
        <section className="pt-5">
          <p className="text-sm text-[var(--dim)]">
            {todayLabelFmt.format(new Date())}
          </p>
          <div className="mt-1 flex items-end justify-between gap-3">
            <h1 className="font-hand text-2xl leading-tight">Aaj ki bikri</h1>
            <p className="font-hand text-4xl text-[var(--accent)]">
              {summary ? fmtRs(summary.today_sale) : "…"}
            </p>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-center">
            <div className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2">
              <p className="text-xs text-[var(--dim)]">Kharcha</p>
              <p className="font-hand text-lg text-[var(--khata-red)]">
                {summary ? fmtRs(summary.today_expense) : "…"}
              </p>
            </div>
            <div className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2">
              <p className="text-xs text-[var(--dim)]">Ghata</p>
              <p
                className="font-hand text-lg"
                style={{ color: "var(--loss)" }}
              >
                {summary ? fmtRs(summary.today_loss) : "…"}
              </p>
            </div>
            <div className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2">
              <p className="text-xs text-[var(--dim)]">Udhaar diya</p>
              <p className="font-hand text-lg text-[var(--marigold)]">
                {summary ? fmtRs(summary.today_credit) : "…"}
              </p>
            </div>
            <div className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2">
              <p className="text-xs text-[var(--dim)]">Jama hua</p>
              <p className="font-hand text-lg text-[var(--accent)]">
                {summary ? fmtRs(summary.today_payment) : "…"}
              </p>
            </div>
          </div>
        </section>

        {/* Haath-free mode — ek baar chalu, phir sirf bolo */}
        <section className="mt-8 text-center">
          <button
            type="button"
            aria-label={
              handsFree ? "Sunna band karo" : "Haath-free mode chalu karo"
            }
            onClick={
              handsFree
                ? () => {
                    stopHandsFree();
                    setHfStatus("Sunna band ho gaya");
                    speakBack("Thik hai, sunna band kar diya.");
                  }
                : startHandsFree
            }
            className={`mx-auto flex h-28 w-28 items-center justify-center rounded-full text-white shadow-lg transition-colors ${
              handsFree
                ? "mic-listening bg-[var(--marigold)]"
                : "bg-[var(--accent)]"
            }`}
            style={{ color: "var(--accent-ink)" }}
          >
            <svg
              width="44"
              height="44"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" x2="12" y1="19" y2="22" />
            </svg>
          </button>
          <p className="font-hand mt-3 text-xl">
            {handsFree ? "Sun raha hoon… bas bolo" : "Haath-free mode"}
          </p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-[var(--dim)]">
            {handsFree
              ? "Jo bologe wo khud likh jayega — udhaari, kharcha, ghata ya jama. Kuch dabana nahi hai."
              : "Ek baar dabao — phir mobile chhoona nahi padega. Bolo “Ramesh ko 500 ka udhaar diya”, entry khud banegi aur main bolkar suna bhi dunga."}
          </p>
          {handsFree && (
            <div className="mx-auto mt-3 max-w-sm rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2 text-left">
              {heardLive && (
                <p className="text-sm text-[var(--dim)]">
                  Sun raha: “{heardLive}”
                </p>
              )}
              {lastHeard && (
                <p className="text-sm">Suna: “{lastHeard}”</p>
              )}
              {hfStatus && (
                <p className="font-hand mt-1 text-lg text-[var(--accent)]">
                  {hfStatus}
                </p>
              )}
            </div>
          )}
          {handsFree && (
            <p className="mx-auto mt-2 max-w-sm text-xs text-[var(--dim)]">
              Bolkar hukum bhi do: “Aaj ka hisaab sunao” · “Ramesh ka udhaar
              kitna hai?” · “Galat ho gaya, hatao” · “Band karo”
            </p>
          )}
          {micNote && (
            <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--khata-red)]">
              {micNote}
            </p>
          )}
          {!speechSupported && !micNote && (
            <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--dim)]">
              Is browser me mic-wali suvidha nahi hai — Chrome me kholo to
              haath-free mode chalega. Tab tak neeche likh kar bhejo, hisaab
              wahi banega.
            </p>
          )}
        </section>

        {/* Likha hua / likhne ka box — haath wala rasta */}
        <section className="mt-6">
          <label htmlFor="bola-hua" className="text-sm font-medium">
            Ya yahan likh kar bhejo
          </label>
          <textarea
            id="bola-hua"
            {...FIELDS.parseSpeech.text}
            rows={2}
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="Jaise — Ramesh ko 500 ka udhaar diya…"
            className="font-hand mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-lg"
          />
          {parseError && (
            <p className="mt-1 text-sm text-[var(--khata-red)]">
              {parseError}
            </p>
          )}
          <button
            type="button"
            disabled={parseMut.isPending || !transcript.trim()}
            onClick={() => parseMut.mutate(transcript.trim())}
            className="mt-2 w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 py-3 font-medium disabled:opacity-50"
            style={{ color: "var(--accent-ink)" }}
          >
            {parseMut.isPending ? "Samajh raha hoon…" : "Hisaab banao"}
          </button>

          <div className="mt-3 flex flex-wrap gap-2">
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => {
                  setTranscript(ex);
                  parseMut.mutate(ex);
                }}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-left text-sm"
              >
                “{ex}”
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-expanded={showManual}
            onClick={() => setShowManual((v) => !v)}
            className="mt-4 text-sm font-medium text-[var(--accent)] underline underline-offset-4"
          >
            {showManual ? "Haath se jodna band karo" : "Haath se hisaab jodo"}
          </button>

          {showManual && (
            <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
              <DraftFields
                draft={manual}
                onChange={setManual}
                idPrefix="manual"
              />
              {manualError && (
                <p className="mt-2 text-sm text-[var(--khata-red)]">
                  {manualError}
                </p>
              )}
              <button
                type="button"
                onClick={submitManual}
                className="mt-3 w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2.5 font-medium"
                style={{ color: "var(--accent-ink)" }}
              >
                Aage badho — check karke likhenge
              </button>
            </div>
          )}
        </section>

        {/* Udhaar baaki */}
        {summary && summary.people.length > 0 && (
          <section className="mt-8">
            <div className="flex items-end justify-between">
              <h2 className="font-hand text-2xl">Udhaar baaki</h2>
              <p className="font-hand text-2xl text-[var(--marigold)]">
                {fmtRs(summary.outstanding_total)}
              </p>
            </div>
            <ul className="mt-2 divide-y divide-[var(--rule)] border-y border-[var(--rule)]">
              {summary.people.map((p) => (
                <li key={p.person}>
                  <button
                    type="button"
                    onClick={() => setPersonKhata(p.person)}
                    aria-label={`${p.person} ka khata kholo`}
                    className="flex w-full items-center justify-between py-2 text-left"
                  >
                    <span className="font-hand text-lg">{p.person}</span>
                    <span className="font-hand text-lg">{fmtRs(p.balance)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Graahak khata — har naam ka apna column */}
        {customers.length > 0 && (
          <section className="mt-8">
            <h2 className="font-hand text-2xl">Graahak khata</h2>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              Har naam ka apna khata — naya graahak bolte hi uska khata khud
              ban jata hai. Naam dabao, uska pura hisaab khulega.
            </p>
            <ul className="mt-2 divide-y divide-[var(--rule)] border-y border-[var(--rule)]">
              {customers.map((c) => (
                <li key={c.person}>
                  <button
                    type="button"
                    onClick={() => setPersonKhata(c.person)}
                    aria-label={`${c.person} ka khata kholo`}
                    className="flex w-full items-center justify-between gap-2 py-2.5 text-left"
                  >
                    <span className="min-w-0">
                      <span className="font-hand block text-lg leading-snug">
                        {c.person}
                      </span>
                      <span className="block text-xs text-[var(--dim)]">
                        Udhaar {fmtRs(c.total_credit)} · Jama{" "}
                        {fmtRs(c.total_payment)} · {c.entry_count} hisaab
                      </span>
                    </span>
                    {c.balance > 0 ? (
                      <span className="font-hand shrink-0 text-lg text-[var(--marigold)]">
                        {fmtRs(c.balance)} baaki
                      </span>
                    ) : (
                      <span className="shrink-0 text-sm text-[var(--accent)]">
                        Saaf
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Khata — purana hisaab */}
        <section className="mt-8">
          <h2 className="font-hand text-2xl">Khata</h2>
          {entriesQuery.isPending && (
            <p className="mt-2 text-sm text-[var(--dim)]">Khata khul raha hai…</p>
          )}
          {entriesQuery.error && (
            <p className="mt-2 text-sm text-[var(--khata-red)]">
              Khata nahi khula — dobara khol kar dekho.
            </p>
          )}
          {!entriesQuery.isPending && entries.length === 0 && (
            <p className="mt-2 text-sm text-[var(--dim)]">
              Khata abhi khaali hai. Upar haath-free mode chalu karke pehla
              hisaab bolo — ya likh kar banao.
            </p>
          )}
          {groups.map((g) => (
            <div key={g.label} className="mt-4">
              <h3 className="text-sm font-semibold tracking-wide text-[var(--dim)]">
                {g.label}
              </h3>
              <div className="relative mt-1">
                <div
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 left-14 w-px bg-[var(--khata-red)] opacity-40"
                />
                <ul>
                  {g.rows.map((row) => (
                    <li
                      key={row.id}
                      className="flex items-start gap-2 border-b border-[var(--rule)] py-2.5"
                    >
                      <span className="w-12 shrink-0 pt-1 text-right text-xs text-[var(--dim)]">
                        {timeFmt.format(new Date(row.created_at))}
                      </span>
                      <span className="w-2 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="font-hand text-lg leading-snug">
                          {TYPE_META[row.type].label}
                          {row.person ? ` — ${row.person}` : ""}
                        </p>
                        {row.item && (
                          <p className="truncate text-sm text-[var(--dim)]">
                            {row.item}
                          </p>
                        )}
                      </div>
                      <span
                        className="font-hand shrink-0 text-lg"
                        style={{ color: TYPE_META[row.type].chip }}
                      >
                        {TYPE_META[row.type].sign}
                        {fmtRs(row.amount)}
                      </span>
                      <button
                        type="button"
                        aria-label={`${TYPE_META[row.type].label} ${fmtRs(row.amount)} sudharo`}
                        onClick={() => openEdit(row)}
                        className="shrink-0 rounded-full border border-[var(--border)] px-2.5 py-1 text-xs"
                      >
                        Sudharo
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ))}
        </section>
      </main>

      {/* Confirm sheet — type karke bheje hisaab check karke likho */}
      {drafts && (
        <Sheet
          title="Ye hisaab likhoon?"
          subtitle={draftRaw}
          onClose={() => setDrafts(null)}
        >
          <div className="space-y-4">
            {drafts.map((d, i) => (
              <div
                key={i}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3"
              >
                <DraftFields
                  draft={d}
                  idPrefix={`draft-${i}`}
                  onChange={(next) =>
                    setDrafts((prev) =>
                      prev
                        ? prev.map((p, j) => (j === i ? next : p))
                        : prev,
                    )
                  }
                />
                {drafts.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setDrafts((prev) =>
                        prev ? prev.filter((_, j) => j !== i) : prev,
                      )
                    }
                    className="mt-2 text-sm text-[var(--khata-red)] underline underline-offset-4"
                  >
                    Ye wala hata do
                  </button>
                )}
              </div>
            ))}
          </div>
          {sheetError && (
            <p className="mt-3 text-sm text-[var(--khata-red)]">
              {sheetError}
            </p>
          )}
          <button
            type="button"
            disabled={addMut.isPending || drafts.length === 0}
            onClick={saveDrafts}
            className="mt-4 w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 py-3 font-medium disabled:opacity-50"
            style={{ color: "var(--accent-ink)" }}
          >
            {addMut.isPending ? "Likh raha hoon…" : "Khata me likho"}
          </button>
          <button
            type="button"
            onClick={() => setDrafts(null)}
            className="mt-2 w-full rounded-[var(--radius)] border border-[var(--border)] px-4 py-2.5"
          >
            Radd karo
          </button>
        </Sheet>
      )}

      {/* Edit sheet — purani entry sudharo / hatao */}
      {editing && editDraft && (
        <Sheet
          title="Hisaab sudharo"
          subtitle={editing.raw_text}
          onClose={() => setEditing(null)}
        >
          <DraftFields
            draft={editDraft}
            onChange={setEditDraft}
            idPrefix="edit"
          />
          {editError && (
            <p className="mt-3 text-sm text-[var(--khata-red)]">
              {editError}
            </p>
          )}
          <button
            type="button"
            disabled={updateMut.isPending}
            onClick={saveEdit}
            className="mt-4 w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 py-3 font-medium disabled:opacity-50"
            style={{ color: "var(--accent-ink)" }}
          >
            {updateMut.isPending ? "Save ho raha hai…" : "Sudhar save karo"}
          </button>
          {confirmDelete ? (
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={deleteMut.isPending}
                onClick={() => deleteMut.mutate(editing.id)}
                className="flex-1 rounded-[var(--radius)] bg-[var(--khata-red)] px-4 py-2.5 font-medium text-white disabled:opacity-50"
              >
                Pakka hata do
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="flex-1 rounded-[var(--radius)] border border-[var(--border)] px-4 py-2.5"
              >
                Rehne do
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="mt-3 w-full rounded-[var(--radius)] border border-[var(--khata-red)] px-4 py-2.5 text-[var(--khata-red)]"
            >
              Ye hisaab hata do
            </button>
          )}
        </Sheet>
      )}

      {/* Ek graahak ka apna khata */}
      {personKhata && (
        <Sheet
          title={`${personKhata} ka khata`}
          onClose={() => setPersonKhata(null)}
        >
          {personCustomer && (
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2">
                <p className="text-xs text-[var(--dim)]">Udhaar diya</p>
                <p className="font-hand text-lg text-[var(--marigold)]">
                  {fmtRs(personCustomer.total_credit)}
                </p>
              </div>
              <div className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2">
                <p className="text-xs text-[var(--dim)]">Jama hua</p>
                <p className="font-hand text-lg text-[var(--accent)]">
                  {fmtRs(personCustomer.total_payment)}
                </p>
              </div>
              <div className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2">
                <p className="text-xs text-[var(--dim)]">Baaki</p>
                <p className="font-hand text-lg">
                  {personCustomer.balance > 0
                    ? fmtRs(personCustomer.balance)
                    : "Saaf"}
                </p>
              </div>
            </div>
          )}
          {personEntriesQuery.isPending && (
            <p className="mt-3 text-sm text-[var(--dim)]">
              Khata khul raha hai…
            </p>
          )}
          {!personEntriesQuery.isPending && personEntries.length === 0 && (
            <p className="mt-3 text-sm text-[var(--dim)]">
              Is naam ka koi hisaab nahi mila.
            </p>
          )}
          <ul className="mt-2 divide-y divide-[var(--rule)]">
            {personEntries.map((row) => (
              <li key={row.id} className="flex items-start gap-2 py-2.5">
                <span className="w-24 shrink-0 pt-1 text-xs text-[var(--dim)]">
                  {dayLabel(row.created_at, todayKey, yesterdayKey)},{" "}
                  {timeFmt.format(new Date(row.created_at))}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-hand text-lg leading-snug">
                    {TYPE_META[row.type].label}
                  </p>
                  {row.item && (
                    <p className="truncate text-sm text-[var(--dim)]">
                      {row.item}
                    </p>
                  )}
                </div>
                <span
                  className="font-hand shrink-0 text-lg"
                  style={{ color: TYPE_META[row.type].chip }}
                >
                  {TYPE_META[row.type].sign}
                  {fmtRs(row.amount)}
                </span>
                <button
                  type="button"
                  aria-label={`${TYPE_META[row.type].label} ${fmtRs(row.amount)} sudharo`}
                  onClick={() => openEdit(row)}
                  className="shrink-0 rounded-full border border-[var(--border)] px-2.5 py-1 text-xs"
                >
                  Sudharo
                </button>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </div>
  );
}

function Sheet({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        aria-label="Band karo"
        onClick={onClose}
        className="absolute inset-0 bg-black/50"
      />
      <div className="relative max-h-[88vh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-[var(--bg)] p-4 pb-8 shadow-xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 text-sm text-[var(--dim)]">“{subtitle}”</p>
            )}
          </div>
          <button
            type="button"
            aria-label="Sheet band karo"
            onClick={onClose}
            className="rounded-full border border-[var(--border)] px-3 py-1 text-sm"
          >
            ✕
          </button>
        </div>
        <div className="mt-3">{children}</div>
      </div>
    </div>
  );
}

function DraftFields({
  draft,
  onChange,
  idPrefix,
}: {
  draft: Draft;
  onChange: (d: Draft) => void;
  idPrefix: string;
}) {
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  return (
    <div className="space-y-3">
      <div>
        <span className="text-sm font-medium" id={`${idPrefix}-type-label`}>
          Hisaab ki kism
        </span>
        <div
          role="group"
          aria-labelledby={`${idPrefix}-type-label`}
          className="mt-1 grid grid-cols-3 gap-1 sm:grid-cols-5"
        >
          {(Object.keys(TYPE_META) as EntryType[]).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={draft.type === t}
              onClick={() => set({ type: t })}
              className={`rounded-[var(--radius)] border px-1 py-2 text-xs font-medium ${
                draft.type === t
                  ? "border-transparent text-white"
                  : "border-[var(--border)] bg-[var(--surface-raised)]"
              }`}
              style={
                draft.type === t
                  ? { backgroundColor: TYPE_META[t].chip }
                  : undefined
              }
            >
              {TYPE_META[t].short}
            </button>
          ))}
        </div>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-amount`} className="text-sm font-medium">
          Rakam (₹)
        </label>
        <input
          id={`${idPrefix}-amount`}
          {...FIELDS.addEntries.entries.amount}
          inputMode="decimal"
          value={draft.amount}
          onChange={(e) => set({ amount: e.target.value })}
          placeholder="500"
          className="font-hand mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-lg"
        />
      </div>
      {(draft.type === "credit" || draft.type === "payment") && (
        <div>
          <label
            htmlFor={`${idPrefix}-person`}
            className="text-sm font-medium"
          >
            Graahak ka naam
          </label>
          <input
            id={`${idPrefix}-person`}
            {...FIELDS.addEntries.entries.person}
            value={draft.person}
            onChange={(e) => set({ person: e.target.value })}
            placeholder="Ramesh"
            className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2"
          />
        </div>
      )}
      <div>
        <label htmlFor={`${idPrefix}-item`} className="text-sm font-medium">
          Samaan / baat (chaaho to)
        </label>
        <input
          id={`${idPrefix}-item`}
          {...FIELDS.addEntries.entries.item}
          value={draft.item}
          onChange={(e) => set({ item: e.target.value })}
          placeholder="cheeni, atta…"
          className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2"
        />
      </div>
    </div>
  );
}
