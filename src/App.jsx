// =============================================================================
// Daily Dashboard — Stage 1: Smart Task List
// =============================================================================
// A personal morning-briefing to-do list with three task types:
//   - Once    : one-time task, vanishes when completed
//   - Daily   : recurring task with streak counter, resets each day
//   - Later   : dormant task, surfaces N days before its due date
//
// Stage 2 (AI Suggestions panel) and Stage 3 (Gmail/Calendar integration)
// will slot in later. Hooks for those are noted in comments.
// =============================================================================

import { useState, useEffect, useMemo, useRef } from 'react';
import { Clock, ChevronDown, Plus, Repeat, CalendarClock, Zap, X, Archive, Search, Link2, FileText, Calendar, ExternalLink, Trash2 } from 'lucide-react';

// -- Helpers ------------------------------------------------------------------
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const yesterdayISO = () => {
  const d = new Date(Date.now() - 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const greetingFor = (hour) => {
  if (hour < 5)  return 'Up late';
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  if (hour < 21) return 'Good evening';
  return 'Wind down';
};
const formatDay  = () => new Date().toLocaleDateString('en-US', { weekday: 'long' });
const formatDate = () => new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
const uid = () => Math.random().toString(36).slice(2, 11);
const daysUntil = (iso) => {
  const t = new Date(todayISO() + 'T00:00:00').getTime();
  const d = new Date(iso + 'T00:00:00').getTime();
  return Math.round((d - t) / 86400000);
};

const DEFAULT_STATE = {
  tasks: [],              // [{ id, type: 'once'|'recurring'|'dormant', text, ... }]
  completionHistory: {},  // { 'YYYY-MM-DD': [{ id, text, type, completedAt }] }
  recurringStreaks: {},   // { taskId: { streak: 12, lastCompletedDate: 'YYYY-MM-DD' } }
};

// -- Component ----------------------------------------------------------------
export default function Dashboard() {
  const [state, setState] = useState(DEFAULT_STATE);
  const [loaded, setLoaded] = useState(false);
  const [completing, setCompleting] = useState({});  // id -> true while animating out
  const [newText, setNewText] = useState('');
  const [newType, setNewType] = useState('once');
  const [newDue, setNewDue] = useState('');
  const [newLead, setNewLead] = useState(14);
  const [showDone, setShowDone] = useState(false);
  const [showLater, setShowLater] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [catalogFilter, setCatalogFilter] = useState('all'); // 'all' | '7d' | 'month' | 'custom'
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogFromDate, setCatalogFromDate] = useState('');
  const [catalogToDate, setCatalogToDate] = useState('');
  const [expandedTaskId, setExpandedTaskId] = useState(null);
  // Done Today expansion uses the entry's completedAt timestamp as key
  // since (id + completedAt) is the unique identifier for a completion.
  const [expandedDoneAt, setExpandedDoneAt] = useState(null);
  // Undo system: when a destructive action happens, snapshot the previous
  // state into `undo`. The toast shows for ~6s; clicking the toast restores
  // the snapshot. Only one undo at a time — a new action replaces the
  // previous opportunity (which is honest: you already moved past it).
  const [undo, setUndo] = useState(null); // { snapshot, label, expires }
  const undoTimerRef = useRef(null);
  const inputRef = useRef(null);

  // Load on mount
  useEffect(() => {
    (async () => {
      try {
        const r = await window.storage.get('dashboard:state');
        if (r && r.value) {
          const parsed = JSON.parse(r.value);
          setState({
            tasks: parsed.tasks || [],
            completionHistory: parsed.completionHistory || {},
            recurringStreaks: parsed.recurringStreaks || {},
          });
        }
      } catch (e) {
        // No saved state yet — fine, start fresh
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  // Save on every change (after initial load)
  useEffect(() => {
    if (!loaded) return;
    (async () => {
      try { await window.storage.set('dashboard:state', JSON.stringify(state)); } catch (e) {}
    })();
  }, [state, loaded]);

  // Escape key closes any expanded task or Done Today detail
  useEffect(() => {
    if (expandedTaskId === null && expandedDoneAt === null) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setExpandedTaskId(null);
        setExpandedDoneAt(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expandedTaskId, expandedDoneAt]);

  // Cleanup undo timer on unmount
  useEffect(() => {
    return () => { if (undoTimerRef.current) clearTimeout(undoTimerRef.current); };
  }, []);

  // -- Computed -----------------------------------------------------------
  const today = todayISO();
  const completedTodayIds = useMemo(() => {
    const list = state.completionHistory[today] || [];
    return new Set(list.map(c => c.id));
  }, [state.completionHistory, today]);

  const todayTasks = useMemo(() => {
    return state.tasks.filter(t => {
      if (completedTodayIds.has(t.id) && !completing[t.id]) return false;
      // Recurring tasks ignore scheduledDate — they always appear daily.
      if (t.type === 'recurring') return true;
      if (t.type === 'once') {
        // If a one-time task was pushed to a future date, hide it until then.
        if (t.scheduledDate && t.scheduledDate > today) return false;
        return true;
      }
      if (t.type === 'dormant') {
        const surfaceAt = new Date(t.dueDate + 'T00:00:00');
        surfaceAt.setDate(surfaceAt.getDate() - (t.leadTimeDays || 0));
        return new Date(today + 'T00:00:00') >= surfaceAt;
      }
      return false;
    });
  }, [state.tasks, completedTodayIds, completing, today]);

  const doneTodayList = state.completionHistory[today] || [];

  const comingUp = useMemo(() => {
    // Two kinds of "waiting" tasks: dormant (scheduled to surface N days
    // before due) and once-tasks pushed to a future scheduledDate.
    // We compute each one's "appearance date" — the date it'll show in
    // today — and sort by that.
    const items = [];
    for (const t of state.tasks) {
      if (t.type === 'dormant') {
        const surfaceAt = new Date(t.dueDate + 'T00:00:00');
        surfaceAt.setDate(surfaceAt.getDate() - (t.leadTimeDays || 0));
        if (new Date(today + 'T00:00:00') < surfaceAt) {
          const iso = `${surfaceAt.getFullYear()}-${String(surfaceAt.getMonth() + 1).padStart(2, '0')}-${String(surfaceAt.getDate()).padStart(2, '0')}`;
          items.push({ task: t, appearsOn: iso });
        }
      } else if (t.type === 'once' && t.scheduledDate && t.scheduledDate > today) {
        items.push({ task: t, appearsOn: t.scheduledDate });
      }
    }
    return items.sort((a, b) => a.appearsOn.localeCompare(b.appearsOn));
  }, [state.tasks, today]);

  // Streak only "alive" if last completion was today or yesterday
  const liveStreak = (taskId) => {
    const s = state.recurringStreaks[taskId];
    if (!s) return null;
    if (s.lastCompletedDate === yesterdayISO() || s.lastCompletedDate === today) return s.streak;
    return null;
  };

  // Catalog: all completed tasks grouped by day, with date-range and search filters.
  // Returns: { groups: [{ date, items: [...] }], totalCount, filteredCount }
  const catalog = useMemo(() => {
    const allDates = Object.keys(state.completionHistory);
    const totalCount = allDates.reduce((sum, d) => sum + (state.completionHistory[d]?.length || 0), 0);

    // Compute lower (from) and upper (to) bounds based on the active filter.
    // Preset filters set `from` to a relative cutoff. Custom mode reads from
    // the user-supplied date inputs. Either bound can be empty (= unbounded).
    let from = null;
    let to = null;
    if (catalogFilter === '7d') {
      const c = new Date(today + 'T00:00:00');
      c.setDate(c.getDate() - 6);  // last 7 days inclusive of today
      from = `${c.getFullYear()}-${String(c.getMonth() + 1).padStart(2, '0')}-${String(c.getDate()).padStart(2, '0')}`;
    } else if (catalogFilter === 'month') {
      const c = new Date(today + 'T00:00:00');
      c.setMonth(c.getMonth() - 1);
      from = `${c.getFullYear()}-${String(c.getMonth() + 1).padStart(2, '0')}-${String(c.getDate()).padStart(2, '0')}`;
    } else if (catalogFilter === 'custom') {
      from = catalogFromDate || null;
      to = catalogToDate || null;
    }

    const q = catalogSearch.trim().toLowerCase();
    const groups = allDates
      .filter(d => (!from || d >= from) && (!to || d <= to))
      .sort((a, b) => b.localeCompare(a))  // newest day first
      .map(d => {
        const items = (state.completionHistory[d] || [])
          .filter(item => !q || item.text.toLowerCase().includes(q))
          .slice()
          .reverse();  // most recently completed in the day shown first
        return { date: d, items };
      })
      .filter(g => g.items.length > 0);

    const filteredCount = groups.reduce((sum, g) => sum + g.items.length, 0);
    return { groups, totalCount, filteredCount };
  }, [state.completionHistory, catalogFilter, catalogSearch, catalogFromDate, catalogToDate, today]);

  // -- Handlers -----------------------------------------------------------
  const addTask = () => {
    const text = newText.trim();
    if (!text) return;
    const id = uid();
    let task;
    if (newType === 'once') {
      task = { id, type: 'once', text, createdAt: today };
    } else if (newType === 'recurring') {
      task = { id, type: 'recurring', text, frequency: 'daily', createdAt: today };
    } else if (newType === 'dormant') {
      if (!newDue) return;
      task = { id, type: 'dormant', text, dueDate: newDue, leadTimeDays: parseInt(newLead) || 0, createdAt: today };
    }
    setState(s => ({ ...s, tasks: [...s.tasks, task] }));
    setNewText('');
    setNewDue('');
    setNewType('once');
    inputRef.current?.focus();
  };

  // Snapshot current state and queue an undo opportunity. Called before
  // every destructive action (complete, delete, push to date). The toast
  // auto-dismisses after 6s; clicking it restores the snapshot.
  const snapshotForUndo = (label) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndo({ snapshot: state, label, expires: Date.now() + 6000 });
    undoTimerRef.current = setTimeout(() => setUndo(null), 6000);
  };

  const performUndo = () => {
    if (!undo) return;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setState(undo.snapshot);
    setUndo(null);
  };

  const completeTask = (task) => {
    if (completing[task.id]) return;
    snapshotForUndo(`Completed "${task.text}"`);
    setCompleting(p => ({ ...p, [task.id]: true }));
    // Wait for animation, then mutate state
    setTimeout(() => {
      setState(s => {
        const ns = { ...s };
        const dayList = ns.completionHistory[today] ? [...ns.completionHistory[today]] : [];
        dayList.push({
          id: task.id,
          text: task.text,
          type: task.type,
          description: task.description || null,
          link: task.link || null,
          completedAt: new Date().toISOString(),
        });
        ns.completionHistory = { ...ns.completionHistory, [today]: dayList };

        if (task.type === 'recurring') {
          const prev = ns.recurringStreaks[task.id] || { streak: 0, lastCompletedDate: null };
          let nextStreak;
          if (prev.lastCompletedDate === today) nextStreak = prev.streak;
          else if (prev.lastCompletedDate === yesterdayISO()) nextStreak = prev.streak + 1;
          else nextStreak = 1;
          ns.recurringStreaks = { ...ns.recurringStreaks, [task.id]: { streak: nextStreak, lastCompletedDate: today } };
        } else {
          // once + dormant: remove the task entirely once completed
          ns.tasks = ns.tasks.filter(t => t.id !== task.id);
        }
        return ns;
      });
      setCompleting(p => { const np = { ...p }; delete np[task.id]; return np; });
    }, 550);
  };

  // Update fields on an existing task. Partial — only changed keys need to
  // be passed. Used by the inline detail view for editing text, description,
  // link, and pushing the task to a different date.
  // If `undoLabel` is provided, the action is registered with the undo system.
  const updateTask = (id, updates, undoLabel = null) => {
    if (undoLabel) snapshotForUndo(undoLabel);
    setState(s => ({
      ...s,
      tasks: s.tasks.map(t => t.id === id ? { ...t, ...updates } : t),
    }));
  };

  const deleteTask = (id) => {
    const task = state.tasks.find(t => t.id === id);
    snapshotForUndo(task ? `Deleted "${task.text}"` : 'Deleted task');
    setState(s => ({
      ...s,
      tasks: s.tasks.filter(t => t.id !== id),
      recurringStreaks: Object.fromEntries(Object.entries(s.recurringStreaks).filter(([k]) => k !== id)),
    }));
  };

  // Unmark a completion — reverse the effect of completeTask. Removes the
  // entry from completionHistory, then either restores the task (for
  // once/dormant which are removed on complete) or rolls back the streak
  // (for recurring). Triggers an undo opportunity in case this was itself
  // a misclick.
  const uncompleteTask = (date, completedAt) => {
    const entry = (state.completionHistory[date] || []).find(i => i.completedAt === completedAt);
    if (!entry) return;
    snapshotForUndo(`Unmarked "${entry.text}"`);

    setState(s => {
      const ns = { ...s };

      // 1. Remove the completion entry from history
      const dayList = (ns.completionHistory[date] || []).filter(i => i.completedAt !== completedAt);
      const nextHistory = { ...ns.completionHistory };
      if (dayList.length === 0) delete nextHistory[date];
      else nextHistory[date] = dayList;
      ns.completionHistory = nextHistory;

      if (entry.type === 'recurring') {
        // Roll back the streak. If today still has another completion of
        // this same recurring task in history, leave the streak alone.
        const stillHasTodayCompletion = (nextHistory[today] || []).some(i => i.id === entry.id);
        if (!stillHasTodayCompletion) {
          const prev = ns.recurringStreaks[entry.id];
          if (prev && prev.lastCompletedDate === today) {
            const rolledBack = Math.max(0, prev.streak - 1);
            // If streak goes to 0, also clear lastCompletedDate. Otherwise
            // we conservatively assume yesterday, since that was the
            // previous step in the chain. (Imperfect but rare edge case.)
            if (rolledBack === 0) {
              const next = { ...ns.recurringStreaks };
              delete next[entry.id];
              ns.recurringStreaks = next;
            } else {
              ns.recurringStreaks = {
                ...ns.recurringStreaks,
                [entry.id]: { streak: rolledBack, lastCompletedDate: yesterdayISO() },
              };
            }
          }
        }
      } else {
        // Once or dormant: the task was removed on complete. Restore it
        // from the entry's snapshot data so it reappears in the today list.
        const alreadyExists = ns.tasks.some(t => t.id === entry.id);
        if (!alreadyExists) {
          const restored = {
            id: entry.id,
            type: entry.type,
            text: entry.text,
            description: entry.description || undefined,
            link: entry.link || undefined,
            createdAt: today,
            // Dormant tasks need a dueDate; if missing (older entry), default
            // to today so they at least show up. The user can re-edit.
            ...(entry.type === 'dormant' ? { dueDate: today, leadTimeDays: 0 } : {}),
          };
          ns.tasks = [...ns.tasks, restored];
        }
      }

      return ns;
    });
  };

  // Remove a single completion entry from the catalog. Identified by date +
  // completedAt timestamp (unique even when the same recurring task has
  // multiple completions across days). Empty days are pruned to keep the
  // history object clean.
  const deleteCompletion = (date, completedAt) => {
    const item = (state.completionHistory[date] || []).find(i => i.completedAt === completedAt);
    snapshotForUndo(item ? `Removed "${item.text}" from catalog` : 'Removed catalog entry');
    setState(s => {
      const dayList = (s.completionHistory[date] || []).filter(item => item.completedAt !== completedAt);
      const nextHistory = { ...s.completionHistory };
      if (dayList.length === 0) {
        delete nextHistory[date];
      } else {
        nextHistory[date] = dayList;
      }
      return { ...s, completionHistory: nextHistory };
    });
  };

  const allDoneAndSomethingDone = todayTasks.length === 0 && doneTodayList.length > 0;
  const totallyEmpty = todayTasks.length === 0 && doneTodayList.length === 0 && state.tasks.length === 0;

  if (!loaded) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ backgroundColor: '#F5F1EA' }}>
        <div className="opacity-40 text-sm">Loading…</div>
      </div>
    );
  }

  // -- Render -------------------------------------------------------------
  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,300..600&family=DM+Sans:wght@400;500;600&display=swap');
        :root {
          --bg: #EEF2F7;          /* lightened ~50% toward white from #DCE5EE */
          --card: #FBFCFD;        /* near-white card, very slight cool tint */
          --ink: #1A2433;         /* deep navy-ink for body text */
          --muted: #5F7088;       /* muted steel for secondary text */
          --muted-soft: #A8B5C4;  /* light steel for borders/icons */
          --accent: #5B7A99;      /* primary steel blue accent (UI: checkbox, pills, fire) */
          --accent-deep: #2F4D6E; /* deeper accent for emphasis */
          --accent-bg: #E8EFF6;   /* faint accent wash for pills */
          --border: #C8D3E0;      /* cool gray-blue border */
          --gold: #F5B82E;        /* warm gold — used for the celebration star + trail */
        }
        .font-display { font-family: 'Fraunces', serif; font-feature-settings: "ss01"; }
        .font-body    { font-family: 'DM Sans', sans-serif; }

        @keyframes streakPulse { 0%,100% { transform: scale(1); } 50% { transform: scale(1.18); } }
        @keyframes checkPop {
          0%   { transform: scale(0) rotate(-30deg); opacity: 0; }
          60%  { transform: scale(1.25) rotate(0deg); opacity: 1; }
          100% { transform: scale(1) rotate(0deg); opacity: 1; }
        }
        @keyframes taskGo {
          0%   { opacity: 1; transform: translateX(0) scale(1); max-height: 120px; padding-top: 14px; padding-bottom: 14px; margin-bottom: 8px; }
          25%  { opacity: 1; transform: translateX(-4px) scale(1.01); }
          55%  { opacity: 0.5; transform: translateX(14px) scale(0.98); }
          100% { opacity: 0; transform: translateX(40px) scale(0.95); max-height: 0; padding-top: 0; padding-bottom: 0; margin-bottom: 0; border-width: 0; }
        }
        @keyframes sparkle {
          0%   { opacity: 0; transform: scale(0) rotate(0deg); }
          40%  { opacity: 1; transform: scale(1.2) rotate(60deg); }
          100% { opacity: 0; transform: scale(0.6) rotate(120deg); }
        }

        /* Star pops off the right side of the task as it leaves —
           rises up, drifts right, rotates, then fades. */
        /* (star-fly handles all star animations — see below) */

        /* Shooting-star effect — main star + smaller trailing stars, with
           straight diagonal dashed speed lines behind them. Inspired by
           classic shooting-star illustration: minimal lines, multiple stars
           scattered along the trajectory, hand-drawn feel. */

        /* Each star flies along its own translate path. Different stars use
           different end positions (set via CSS vars) so they spread out. */
        @keyframes starFly {
          0%   { opacity: 0; transform: translate(0, 0) scale(0) rotate(var(--start-rot, -10deg)); }
          20%  { opacity: 1; transform: translate(calc(var(--dx) * 0.25), calc(var(--dy) * 0.25)) scale(1) rotate(var(--mid-rot, 5deg)); }
          75%  { opacity: 1; transform: translate(calc(var(--dx) * 0.85), calc(var(--dy) * 0.85)) scale(1) rotate(var(--end-rot, 20deg)); }
          100% { opacity: 0; transform: translate(var(--dx), var(--dy)) scale(0.85) rotate(calc(var(--end-rot, 20deg) + 10deg)); }
        }
        .star-fly {
          position: absolute;
          right: var(--start-right, 14px);
          top: 50%;
          margin-top: var(--start-top, -10px);
          pointer-events: none;
          color: var(--gold);
          filter: drop-shadow(0 1px 2px rgba(245, 184, 46, 0.4));
          animation: starFly var(--dur, 720ms) cubic-bezier(0.2, 0.8, 0.4, 1) forwards;
          animation-delay: var(--delay, 0ms);
          z-index: 2;
          opacity: 0;
        }

        /* Speed lines — straight diagonal dashes that draw in then fade.
           Each line uses pathLength="100" + dashoffset to draw from one end. */
        @keyframes lineDraw {
          0%   { stroke-dashoffset: 100; opacity: 0; }
          25%  { stroke-dashoffset: 50;  opacity: 0.9; }
          70%  { stroke-dashoffset: 0;   opacity: 0.6; }
          100% { stroke-dashoffset: -120; opacity: 0; }
        }
        .trail-svg {
          position: absolute;
          right: -14px;
          top: 50%;
          margin-top: -22px;
          pointer-events: none;
          overflow: visible;
          z-index: 1;
        }
        .speed-line {
          fill: none;
          stroke: var(--gold);
          stroke-linecap: round;
          stroke-dasharray: 100;
          stroke-dashoffset: 100;
          animation: lineDraw 720ms cubic-bezier(0.2, 0.7, 0.3, 1) forwards;
        }
        .speed-1 { stroke-width: 1.5;  animation-delay: 0ms;   }
        .speed-2 { stroke-width: 1.1;  animation-delay: 40ms;  }
        .speed-3 { stroke-width: 0.85; animation-delay: 80ms;  }
        .speed-4 { stroke-width: 0.65; animation-delay: 120ms; }

        .task-leaving { animation: taskGo 550ms cubic-bezier(0.4, 0.0, 0.2, 1) forwards; pointer-events: none; }
        .check-pop    { animation: checkPop 380ms cubic-bezier(0.34, 1.56, 0.64, 1) forwards; }

        /* Tiny accent burst around the checkbox — short lines and dots that
           radiate outward from the checkbox center, fade out quickly.
           Each accent uses CSS vars for angle/distance/delay so they can
           be scattered without writing per-element keyframes. */
        @keyframes accentRadiate {
          0%   { opacity: 0; transform: rotate(var(--angle)) translateX(0) scale(0.4); }
          25%  { opacity: 1; transform: rotate(var(--angle)) translateX(calc(var(--dist) * 0.7)) scale(1.1); }
          70%  { opacity: 1; transform: rotate(var(--angle)) translateX(calc(var(--dist) * 0.95)) scale(1); }
          100% { opacity: 0; transform: rotate(var(--angle)) translateX(var(--dist)) scale(0.85); }
        }
        .accent-burst {
          position: absolute;
          left: 50%;
          top: 50%;
          pointer-events: none;
          transform-origin: 0 0;
          animation: accentRadiate 700ms cubic-bezier(0.2, 0.8, 0.4, 1) forwards;
          animation-delay: var(--delay, 0ms);
          opacity: 0;
        }
        .accent-line {
          width: 7px;
          height: 2px;
          background: var(--gold);
          border-radius: 1px;
        }
        .accent-dot {
          width: 3.5px;
          height: 3.5px;
          background: var(--gold);
          border-radius: 50%;
        }
        .streak-pulse { animation: streakPulse 380ms ease-out; }
        .sparkle      { animation: sparkle 600ms ease-out forwards; }

        .task-row { transition: background-color 200ms ease, border-color 200ms ease, transform 200ms ease; }
        .task-row:hover { background-color: rgba(91, 122, 153, 0.04); }

        .checkbox {
          transition: border-color 200ms ease, background-color 200ms ease, transform 150ms ease;
        }
        .checkbox:hover { border-color: var(--accent); transform: scale(1.08); }
        .checkbox.checked { background-color: var(--accent); border-color: var(--accent); }

        .pill {
          transition: all 180ms ease;
        }
        .pill.active {
          background-color: var(--ink);
          color: var(--card);
          border-color: var(--ink);
        }

        .grain::before {
          content: '';
          position: fixed; inset: 0;
          pointer-events: none;
          opacity: 0.25;
          background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.18 0 0 0 0 0.24 0 0 0 0 0.32 0 0 0 0.06 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
          z-index: 1;
        }

        input::placeholder { color: var(--muted); opacity: 0.75; }
        input[type=date]::-webkit-calendar-picker-indicator { opacity: 0.5; cursor: pointer; }

        /* ── Undo toast (bottom-right) ──────────────────────────────────
           Quiet snackbar that appears after destructive actions. Slides up
           from below, has a slim progress bar showing the time remaining,
           and disappears either when clicked or after 6s. */
        @keyframes undoSlideUp {
          from { opacity: 0; transform: translateY(20px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes undoProgress {
          from { transform: scaleX(1); }
          to   { transform: scaleX(0); }
        }
        .undo-toast {
          position: fixed;
          right: 18px;
          bottom: 18px;
          background: var(--ink);
          color: var(--card);
          border-radius: 10px;
          box-shadow: 0 4px 12px rgba(26, 36, 51, 0.15), 0 8px 24px rgba(26, 36, 51, 0.1);
          font-family: 'DM Sans', sans-serif;
          font-size: 13px;
          z-index: 60;
          overflow: hidden;
          animation: undoSlideUp 220ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
          min-width: 240px;
          max-width: 380px;
        }
        .undo-toast-progress {
          height: 2px;
          background: var(--gold);
          transform-origin: left center;
          animation: undoProgress 6000ms linear forwards;
        }
        .undo-toast-content {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 11px 11px 11px 16px;
        }
        .undo-toast-label {
          flex: 1;
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .undo-toast-button {
          padding: 4px 11px;
          background: transparent;
          border: 0.5px solid rgba(251, 252, 253, 0.25);
          border-radius: 999px;
          color: var(--gold);
          font-family: 'DM Sans', sans-serif;
          font-size: 12px;
          font-weight: 500;
          cursor: pointer;
          transition: all 150ms ease;
        }
        .undo-toast-button:hover {
          background: rgba(245, 184, 46, 0.12);
          border-color: var(--gold);
        }
        .undo-toast-dismiss {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 22px;
          height: 22px;
          border-radius: 6px;
          background: transparent;
          border: 0;
          color: rgba(251, 252, 253, 0.55);
          cursor: pointer;
          transition: all 150ms ease;
        }
        .undo-toast-dismiss:hover {
          color: var(--card);
          background: rgba(251, 252, 253, 0.08);
        }

        /* ── Catalog chip (bottom-left) ──────────────────────────────── */
        .catalog-chip {
          position: fixed;
          left: 18px;
          bottom: 18px;
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 7px 11px;
          background: var(--card);
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          font-size: 11px;
          font-family: 'DM Sans', sans-serif;
          font-feature-settings: "tnum";  /* tabular figures so the count doesn't jump */
          box-shadow: 0 1px 3px rgba(26, 36, 51, 0.06), 0 4px 12px rgba(26, 36, 51, 0.04);
          cursor: pointer;
          transition: all 180ms ease;
          z-index: 5;
        }
        .catalog-chip:hover {
          color: var(--ink);
          border-color: var(--accent);
          transform: translateY(-1px);
          box-shadow: 0 2px 6px rgba(26, 36, 51, 0.08), 0 6px 16px rgba(26, 36, 51, 0.06);
        }
        .catalog-chip span { font-weight: 500; }

        /* ── Catalog panel (slide-over from left) ────────────────────── */
        @keyframes panelSlideIn {
          from { transform: translateX(-100%); }
          to   { transform: translateX(0); }
        }
        @keyframes panelFadeIn {
          from { opacity: 0; }
          to   { opacity: 1; }
        }
        .catalog-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(26, 36, 51, 0.25);
          backdrop-filter: blur(2px);
          z-index: 50;
          animation: panelFadeIn 200ms ease forwards;
        }
        .catalog-panel {
          position: fixed;
          left: 0;
          top: 0;
          bottom: 0;
          width: 100%;
          max-width: 440px;
          background: var(--bg);
          box-shadow: 8px 0 32px rgba(26, 36, 51, 0.12);
          z-index: 51;
          display: flex;
          flex-direction: column;
          animation: panelSlideIn 280ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
        }
        .catalog-header {
          padding: 28px 28px 18px;
          border-bottom: 0.5px solid var(--border);
        }
        .catalog-body {
          flex: 1;
          overflow-y: auto;
          padding: 18px 28px 32px;
        }
        .catalog-day-header {
          font-size: 11px;
          text-transform: uppercase;
          letter-spacing: 0.18em;
          color: var(--muted);
          margin: 22px 0 10px;
          padding-bottom: 6px;
          border-bottom: 0.5px solid var(--border);
        }
        .catalog-day-header:first-child { margin-top: 0; }
        .catalog-item {
          display: flex;
          align-items: flex-start;
          gap: 10px;
          padding: 8px 0;
          font-size: 14px;
          color: var(--ink);
          line-height: 1.5;
        }
        .catalog-item-bullet {
          width: 5px;
          height: 5px;
          border-radius: 50%;
          background: var(--accent);
          margin-top: 8px;
          flex-shrink: 0;
        }
        .catalog-item-delete {
          flex-shrink: 0;
          width: 22px;
          height: 22px;
          border-radius: 6px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          border: 0;
          color: var(--muted-soft);
          cursor: pointer;
          opacity: 0;
          transition: opacity 150ms ease, background-color 150ms ease, color 150ms ease;
          margin-top: 2px;
        }
        .catalog-item:hover .catalog-item-delete { opacity: 0.6; }
        .catalog-item-delete:hover {
          opacity: 1 !important;
          background: rgba(180, 50, 50, 0.08);
          color: #B43232;
        }

        /* Hover-reveal delete buttons for today-list and coming-up rows.
           Using plain CSS (not Tailwind group-hover) because the artifact
           runtime doesn't reliably compile group-hover variants. */
        .row-delete {
          flex-shrink: 0;
          background: transparent;
          border: 0;
          padding: 4px;
          color: var(--muted);
          cursor: pointer;
          opacity: 0;
          transition: opacity 150ms ease, color 150ms ease;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 4px;
        }
        .task-row:hover .row-delete { opacity: 0.5; }
        .row-delete:hover { opacity: 1 !important; color: #B43232; }

        /* Same pattern for the Coming Up dormant rows */
        /* Coming Up rows — clickable to expand into the same TaskDetailPanel
           used by the today list. Restyled to feel slightly heavier than a
           bare list (small card-like appearance) so the click affordance
           reads clearly, but still quieter than the main today rows. */
        .comingup-item {
          position: relative;
          background: transparent;
          border: 0.5px solid transparent;
          border-radius: 8px;
          transition: background-color 150ms ease, border-color 150ms ease;
        }
        .comingup-item:hover {
          background-color: rgba(91, 122, 153, 0.04);
        }
        .comingup-item.comingup-expanded {
          background-color: var(--card);
          border-color: var(--accent);
          box-shadow: 0 4px 16px rgba(91, 122, 153, 0.08);
        }
        .comingup-row-button {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 8px 32px 8px 10px;  /* right padding leaves room for delete */
          background: transparent;
          border: 0;
          color: var(--muted);
          font-size: 14px;
          text-align: left;
          cursor: pointer;
          font-family: inherit;
        }
        .comingup-date {
          font-family: 'DM Sans', sans-serif;
          font-feature-settings: "tnum";  /* tabular figures keep dates aligned */
          font-size: 12px;
          color: var(--muted-soft);
        }
        .comingup-item:hover .comingup-date,
        .comingup-expanded .comingup-date {
          color: var(--muted);
        }
        .comingup-delete {
          position: absolute;
          right: 6px;
          top: 8px;
        }
        .comingup-item:hover .comingup-delete { opacity: 0.5; }
        .comingup-delete:hover { opacity: 1 !important; color: #B43232; }
        /* Tighten the detail panel slightly when nested under a Coming Up row */
        .comingup-item .task-detail { padding: 4px 14px 14px; }

        /* ── Done Today rows ────────────────────────────────────────
           Completed-task list items. Quieter than today/coming-up rows —
           smaller bullet, muted text, line-through deemphasised. */
        .done-item {
          position: relative;
          background: transparent;
          border: 0.5px solid transparent;
          border-radius: 8px;
          transition: background-color 150ms ease, border-color 150ms ease;
        }
        .done-item:hover { background-color: rgba(91, 122, 153, 0.04); }
        .done-item.done-expanded {
          background-color: var(--card);
          border-color: var(--accent);
          box-shadow: 0 4px 16px rgba(91, 122, 153, 0.08);
        }
        .done-row-button {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 7px 10px;
          background: transparent;
          border: 0;
          color: var(--muted);
          font-size: 13px;
          text-align: left;
          cursor: pointer;
          font-family: inherit;
        }
        .done-bullet {
          width: 5px;
          height: 5px;
          border-radius: 50%;
          background: var(--accent);
          flex-shrink: 0;
          opacity: 0.7;
        }
        .done-text {
          text-decoration: line-through;
          text-decoration-color: var(--muted-soft);
          text-decoration-thickness: 0.5px;
        }
        .done-time {
          font-family: 'DM Sans', sans-serif;
          font-feature-settings: "tnum";
          font-size: 11px;
          color: var(--muted-soft);
        }
        .done-item:hover .done-time,
        .done-expanded .done-time {
          color: var(--muted);
        }

        /* Done Today detail panel — read-only view with Unmark/Close footer */
        .done-detail {
          padding: 4px 14px 14px;
          border-top: 0.5px dashed var(--border);
          animation: detailExpand 200ms ease forwards;
        }
        .done-detail-field {
          margin-top: 12px;
        }
        .done-detail-text {
          font-size: 13px;
          color: var(--ink);
          line-height: 1.5;
          padding: 4px 0;
        }
        .done-detail-link {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 13px;
          color: var(--accent);
          text-decoration: none;
          padding: 4px 0;
          word-break: break-all;
        }
        .done-detail-link:hover {
          color: var(--accent-deep);
          text-decoration: underline;
        }
        .done-detail-unmark {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 5px 11px;
          font-size: 12px;
          background: transparent;
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
          font-family: 'DM Sans', sans-serif;
        }
        .done-detail-unmark:hover {
          color: var(--accent);
          border-color: var(--accent);
          background: var(--accent-bg);
        }

        /* ── Inline task detail panel ─────────────────────────────────
           Sits underneath a task row when expanded. Quiet visual
           treatment — same card background, no jarring borders. */
        @keyframes detailExpand {
          from { opacity: 0; transform: translateY(-4px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        .task-expanded { box-shadow: 0 4px 16px rgba(91, 122, 153, 0.08); }
        .task-detail {
          padding: 4px 18px 18px;
          border-top: 0.5px dashed var(--border);
          margin: 0 0 0 0;
          animation: detailExpand 200ms ease forwards;
        }
        /* Rename row — sits at the top of the panel, just below the
           dotted divider. Resting state is a quiet pill button. Active
           state is an input with a small cancel button. */
        .task-detail-rename-row {
          padding-top: 12px;
          margin-bottom: 4px;
        }
        .task-detail-rename-button {
          display: inline-flex;
          align-items: center;
          padding: 4px 11px;
          font-size: 11px;
          background: transparent;
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
          font-family: 'DM Sans', sans-serif;
        }
        .task-detail-rename-button:hover {
          color: var(--ink);
          border-color: var(--muted);
          background-color: rgba(91, 122, 153, 0.04);
        }
        .task-detail-rename-active {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .task-detail-rename-input {
          flex: 1;
          padding: 6px 10px;
          background: var(--bg);
          border: 0.5px solid var(--accent);
          border-radius: 8px;
          font-size: 14px;
          color: var(--ink);
          font-family: 'DM Sans', sans-serif;
          font-weight: 500;
          outline: none;
        }
        .task-detail-rename-cancel {
          flex-shrink: 0;
          width: 26px;
          height: 26px;
          border-radius: 6px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          border: 0.5px solid var(--border);
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
        }
        .task-detail-rename-cancel:hover {
          color: var(--ink);
          border-color: var(--muted);
        }
        .task-detail-field {
          margin-top: 14px;
        }
        .task-detail-label {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: 0.18em;
          color: var(--muted);
          margin-bottom: 6px;
        }
        .task-detail-textarea {
          width: 100%;
          padding: 8px 10px;
          background: var(--bg);
          border: 0.5px solid var(--border);
          border-radius: 8px;
          font-size: 13px;
          color: var(--ink);
          font-family: 'DM Sans', sans-serif;
          line-height: 1.5;
          resize: vertical;
          outline: none;
          min-height: 60px;
          transition: border-color 150ms ease;
        }
        .task-detail-textarea:focus { border-color: var(--accent); }
        .task-detail-link-row {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .task-detail-input {
          flex: 1;
          padding: 7px 10px;
          background: var(--bg);
          border: 0.5px solid var(--border);
          border-radius: 8px;
          font-size: 13px;
          color: var(--ink);
          font-family: 'DM Sans', sans-serif;
          outline: none;
          transition: border-color 150ms ease;
        }
        .task-detail-input:focus { border-color: var(--accent); }
        .task-detail-link-open {
          flex-shrink: 0;
          width: 30px;
          height: 30px;
          border-radius: 6px;
          display: flex;
          align-items: center;
          justify-content: center;
          color: var(--muted);
          background: var(--bg);
          border: 0.5px solid var(--border);
          transition: all 150ms ease;
        }
        .task-detail-link-open:hover {
          color: var(--accent);
          border-color: var(--accent);
        }
        .task-detail-pill-action {
          flex-shrink: 0;
          padding: 6px 11px;
          font-size: 11px;
          background: transparent;
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
          font-family: 'DM Sans', sans-serif;
        }
        .task-detail-pill-action:hover {
          color: var(--ink);
          border-color: var(--muted);
        }

        /* Quick-action buttons for date presets (Tomorrow, +3 days, Next week).
           Same vocabulary as the Once/Daily/Later type pills — active state
           inverts to dark fill so the current selection is unmistakable. */
        .task-detail-quick-row {
          display: flex;
          gap: 6px;
          margin-bottom: 10px;
          flex-wrap: wrap;
        }
        .task-detail-quick {
          padding: 5px 11px;
          font-size: 11px;
          background: transparent;
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
          font-family: 'DM Sans', sans-serif;
        }
        .task-detail-quick:hover {
          color: var(--ink);
          border-color: var(--muted);
        }
        .task-detail-quick.active {
          background: var(--ink);
          color: var(--card);
          border-color: var(--ink);
        }
        .task-detail-hint {
          margin-top: 8px;
          font-size: 11px;
          color: var(--muted);
          font-style: italic;
        }
        .task-detail-footer {
          margin-top: 16px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }
        .task-detail-delete {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 5px 11px;
          font-size: 12px;
          background: transparent;
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
          font-family: 'DM Sans', sans-serif;
        }
        .task-detail-delete:hover {
          color: #B43232;
          border-color: rgba(180, 50, 50, 0.4);
          background: rgba(180, 50, 50, 0.06);
        }
        .task-detail-close {
          padding: 5px 13px;
          font-size: 12px;
          background: transparent;
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
          font-family: 'DM Sans', sans-serif;
        }
        .task-detail-close:hover { color: var(--ink); border-color: var(--muted); }

        /* When a task is expanded, soften the body button hover state
           so it doesn't keep highlighting beneath the open panel. */
        .task-row.task-expanded .task-body { cursor: default; }
        .task-body { cursor: pointer; background: transparent; border: 0; padding: 0; font-family: inherit; }
        .task-body:hover { opacity: 0.85; transition: opacity 150ms ease; }

        .catalog-filter-pill {
          display: inline-flex;
          align-items: center;
          padding: 5px 11px;
          font-size: 11px;
          background: transparent;
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
          font-family: 'DM Sans', sans-serif;
        }
        .catalog-filter-pill:hover { color: var(--ink); }
        .catalog-filter-pill.active {
          background: var(--ink);
          color: var(--card);
          border-color: var(--ink);
        }
        .catalog-search {
          width: 100%;
          padding: 8px 0 8px 26px;
          background: transparent;
          border: 0;
          border-bottom: 0.5px solid var(--border);
          font-size: 14px;
          color: var(--ink);
          outline: none;
          font-family: 'DM Sans', sans-serif;
        }
        .catalog-search:focus { border-bottom-color: var(--ink); }

        /* Custom date range row, shown when 'Custom' filter pill is active */
        .catalog-date-row {
          display: flex;
          align-items: center;
          gap: 14px;
          margin-top: 14px;
          padding-top: 12px;
          border-top: 0.5px dashed var(--border);
          flex-wrap: wrap;
        }
        .catalog-date-field {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .catalog-date-label {
          font-size: 11px;
          text-transform: uppercase;
          letter-spacing: 0.16em;
          color: var(--muted);
        }
        .catalog-date-input {
          background: transparent;
          border: 0;
          border-bottom: 0.5px solid var(--border);
          padding: 4px 0;
          font-size: 13px;
          color: var(--ink);
          font-family: 'DM Sans', sans-serif;
          outline: none;
          min-width: 120px;
        }
        .catalog-date-input:focus { border-bottom-color: var(--ink); }
        .catalog-date-input:invalid { color: var(--muted); }  /* empty date appears muted */
        .catalog-date-clear {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 9px;
          font-size: 11px;
          background: transparent;
          border: 0.5px solid var(--border);
          border-radius: 999px;
          color: var(--muted);
          cursor: pointer;
          transition: all 150ms ease;
          font-family: 'DM Sans', sans-serif;
        }
        .catalog-date-clear:hover { color: var(--ink); border-color: var(--muted); }
      `}</style>

      <div className="font-body min-h-screen grain relative" style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }}>
        <div className="max-w-2xl mx-auto px-6 py-12 relative" style={{ zIndex: 2 }}>

          {/* ── Header ────────────────────────────────────────────── */}
          <header className="mb-12">
            <p className="text-xs uppercase tracking-[0.25em] mb-3" style={{ color: 'var(--muted)' }}>
              {greetingFor(new Date().getHours())}
            </p>
            <h1 className="font-body font-medium leading-none" style={{ fontSize: '4.5rem', letterSpacing: '-0.035em', color: 'var(--ink)' }}>
              {formatDay()}
            </h1>
            <p className="font-body mt-2" style={{ fontSize: '1.25rem', color: 'var(--muted)', letterSpacing: '-0.01em', fontWeight: 400 }}>
              {formatDate()}
            </p>
          </header>

          {/* ── Quick Add ─────────────────────────────────────────── */}
          <div className="mb-10">
            <div className="flex items-center gap-2 mb-3">
              <input
                ref={inputRef}
                type="text"
                value={newText}
                onChange={e => setNewText(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && addTask()}
                placeholder="What's on your mind…"
                className="flex-1 bg-transparent border-0 border-b py-3 text-lg outline-none focus:ring-0"
                style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
                onFocus={e => e.target.style.borderColor = 'var(--ink)'}
                onBlur={e => e.target.style.borderColor = 'var(--border)'}
              />
              <button
                onClick={addTask}
                disabled={!newText.trim() || (newType === 'dormant' && !newDue)}
                className="ml-2 w-10 h-10 rounded-full flex items-center justify-center transition-all hover:scale-105 disabled:opacity-30 disabled:cursor-not-allowed"
                style={{ backgroundColor: 'var(--ink)', color: 'var(--card)' }}
                aria-label="Add task"
              >
                <Plus size={18} strokeWidth={2.2} />
              </button>
            </div>

            {/* Type pills */}
            <div className="flex items-center gap-2 text-sm">
              <TypePill active={newType === 'once'} onClick={() => setNewType('once')} icon={Zap} label="Once" />
              <TypePill active={newType === 'recurring'} onClick={() => setNewType('recurring')} icon={Repeat} label="Daily" />
              <TypePill active={newType === 'dormant'} onClick={() => setNewType('dormant')} icon={CalendarClock} label="Later" />
            </div>

            {/* Dormant extra fields */}
            {newType === 'dormant' && (
              <div className="mt-4 flex items-center gap-3 text-sm" style={{ color: 'var(--muted)' }}>
                <div className="flex items-center gap-2">
                  <span>Due</span>
                  <input
                    type="date"
                    value={newDue}
                    onChange={e => setNewDue(e.target.value)}
                    min={today}
                    className="bg-transparent border-b py-1 outline-none"
                    style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
                  />
                </div>
                <span style={{ color: 'var(--muted-soft)' }}>·</span>
                <div className="flex items-center gap-2">
                  <span>Surface</span>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    value={newLead}
                    onChange={e => setNewLead(e.target.value)}
                    className="bg-transparent border-b py-1 outline-none w-12 text-center"
                    style={{ borderColor: 'var(--border)', color: 'var(--ink)' }}
                  />
                  <span>days before</span>
                </div>
              </div>
            )}
          </div>

          {/* ── Today list / End-of-day / Empty ───────────────────── */}
          <section className="mb-12">
            {todayTasks.length > 0 ? (
              <ul className="space-y-2">
                {todayTasks.map(task => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    streak={liveStreak(task.id)}
                    leaving={!!completing[task.id]}
                    expanded={expandedTaskId === task.id}
                    onComplete={() => completeTask(task)}
                    onDelete={() => deleteTask(task.id)}
                    onExpandToggle={() => setExpandedTaskId(expandedTaskId === task.id ? null : task.id)}
                    onUpdate={(updates, undoLabel) => updateTask(task.id, updates, undoLabel)}
                  />
                ))}
              </ul>
            ) : allDoneAndSomethingDone ? (
              <EndOfDay count={doneTodayList.length} />
            ) : totallyEmpty ? (
              <EmptyState />
            ) : (
              <EndOfDay count={doneTodayList.length} />
            )}
          </section>

          {/* ── Done Today (collapsed) ────────────────────────────── */}
          {doneTodayList.length > 0 && (
            <CollapsibleSection
              label={`Done today · ${doneTodayList.length}`}
              open={showDone}
              onToggle={() => setShowDone(v => !v)}
            >
              <ul className="space-y-1">
                {doneTodayList.slice().reverse().map(item => {
                  const isOpen = expandedDoneAt === item.completedAt;
                  const completedTime = new Date(item.completedAt).toLocaleTimeString('en-US', {
                    hour: 'numeric', minute: '2-digit',
                  });
                  return (
                    <li
                      key={item.id + item.completedAt}
                      className={`done-item ${isOpen ? 'done-expanded' : ''}`}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedDoneAt(isOpen ? null : item.completedAt)}
                        className="done-row-button"
                        aria-expanded={isOpen}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="done-bullet" />
                          <span className="done-text truncate">{item.text}</span>
                          {item.type === 'recurring' && <Repeat size={11} className="opacity-50 shrink-0" />}
                          {item.type === 'dormant' && <Clock size={11} className="opacity-50 shrink-0" />}
                          {item.description && <FileText size={11} className="opacity-50 shrink-0" />}
                          {item.link && <Link2 size={11} className="opacity-50 shrink-0" />}
                        </div>
                        <span className="done-time shrink-0">{completedTime}</span>
                      </button>

                      {isOpen && (
                        <DoneDetailPanel
                          item={item}
                          onUnmark={() => {
                            setExpandedDoneAt(null);
                            uncompleteTask(today, item.completedAt);
                          }}
                          onClose={() => setExpandedDoneAt(null)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </CollapsibleSection>
          )}

          {/* ── Coming Up (collapsed) ─────────────────────────────── */}
          {comingUp.length > 0 && (
            <CollapsibleSection
              label={`Coming up · ${comingUp.length}`}
              open={showLater}
              onToggle={() => setShowLater(v => !v)}
            >
              <ul className="space-y-1">
                {comingUp.map(({ task: t, appearsOn }) => {
                  const isExpanded = expandedTaskId === t.id;
                  const dateObj = new Date(appearsOn + 'T00:00:00');
                  const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'short' });
                  const numericDate = dateObj.toLocaleDateString('en-US', {
                    month: 'numeric', day: 'numeric', year: '2-digit'
                  });
                  return (
                    <li
                      key={t.id}
                      className={`comingup-item ${isExpanded ? 'comingup-expanded' : ''}`}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedTaskId(isExpanded ? null : t.id)}
                        className="comingup-row-button"
                        aria-expanded={isExpanded}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Clock size={12} className="opacity-50 shrink-0" />
                          <span className="truncate">{t.text}</span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="comingup-date">
                            {weekday}, {numericDate}
                          </span>
                        </div>
                      </button>
                      {!isExpanded && (
                        <button
                          onClick={(e) => { e.stopPropagation(); deleteTask(t.id); }}
                          className="row-delete comingup-delete"
                          aria-label="Remove task"
                          title="Remove this task"
                        >
                          <Trash2 size={12} strokeWidth={1.7} />
                        </button>
                      )}

                      {/* Inline detail panel for Coming Up tasks too */}
                      {isExpanded && (
                        <TaskDetailPanel
                          task={t}
                          isOnce={t.type === 'once'}
                          onUpdate={(updates, undoLabel) => updateTask(t.id, updates, undoLabel)}
                          onDelete={() => { setExpandedTaskId(null); deleteTask(t.id); }}
                          onClose={() => setExpandedTaskId(null)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </CollapsibleSection>
          )}

          {/* Footer note */}
          <footer className="mt-20 text-xs text-center" style={{ color: 'var(--muted-soft)' }}>
            Stage 1 · Local task list · Storage persists per account
          </footer>
        </div>

        {/* ── Catalog button — fixed bottom-left chip ──────────────────── */}
        <button
          onClick={() => setShowCatalog(true)}
          className="catalog-chip"
          aria-label="Open completion catalog"
          title="Browse completed tasks"
        >
          <Archive size={13} strokeWidth={2.2} />
          <span>{catalog.totalCount}</span>
        </button>

        {/* ── Catalog slide-over panel ─────────────────────────────────── */}
        {showCatalog && (
          <CatalogPanel
            catalog={catalog}
            filter={catalogFilter}
            setFilter={setCatalogFilter}
            search={catalogSearch}
            setSearch={setCatalogSearch}
            fromDate={catalogFromDate}
            setFromDate={setCatalogFromDate}
            toDate={catalogToDate}
            setToDate={setCatalogToDate}
            onDelete={deleteCompletion}
            onClose={() => setShowCatalog(false)}
          />
        )}

        {/* ── Undo toast — fixed bottom-right ──────────────────────────── */}
        {undo && (
          <UndoToast
            label={undo.label}
            onUndo={performUndo}
            onDismiss={() => {
              if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
              setUndo(null);
            }}
          />
        )}
      </div>
    </>
  );
}

// =============================================================================
// Sub-components
// =============================================================================

function TypePill({ active, onClick, icon: Icon, label }) {
  return (
    <button
      onClick={onClick}
      className={`pill flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs ${active ? 'active' : ''}`}
      style={{
        backgroundColor: active ? 'var(--ink)' : 'transparent',
        color: active ? 'var(--card)' : 'var(--muted)',
        borderColor: active ? 'var(--ink)' : 'var(--border)',
      }}
    >
      <Icon size={12} strokeWidth={2.2} />
      {label}
    </button>
  );
}

function TaskRow({ task, streak, leaving, expanded, onComplete, onDelete, onExpandToggle, onUpdate }) {
  const [streakPulse, setStreakPulse] = useState(false);
  const isDormant = task.type === 'dormant';
  const isRecurring = task.type === 'recurring';
  const isOnce = task.type === 'once';
  const hasDescription = !!(task.description && task.description.trim());
  const hasLink = !!(task.link && task.link.trim());

  const handleCheckboxClick = (e) => {
    e.stopPropagation();
    if (leaving) return;
    if (isRecurring) {
      setStreakPulse(true);
      setTimeout(() => setStreakPulse(false), 380);
    }
    setTimeout(onComplete, isRecurring ? 200 : 50);
  };

  const handleRowClick = () => {
    if (leaving) return;
    onExpandToggle();
  };

  return (
    <li
      className={`task-row relative rounded-xl border ${leaving ? 'task-leaving' : ''} ${expanded ? 'task-expanded' : ''}`}
      style={{ backgroundColor: 'var(--card)', borderColor: expanded ? 'var(--accent)' : 'var(--border)' }}
    >
      <div className="task-row-inner flex items-center gap-4 px-4 py-3.5">
      {/* Shooting star formation — main star + 3 smaller trailing stars,
          plus straight diagonal speed lines behind them. Each star defines
          its own trajectory via CSS custom properties (--dx, --dy, etc).
          Speed lines come from the lower-left and stream up-and-right
          past the row's right edge, like the reference illustration. */}
      {leaving && (
        <>
          {/* Speed lines — straight diagonal dashes drawn from lower-left
              to upper-right. SVG canvas is 56×40. Lines are roughly
              parallel but slightly offset to feel hand-drawn. */}
          <svg className="trail-svg" width="56" height="40" viewBox="0 0 56 40" fill="none">
            <line className="speed-line speed-1" pathLength="100" x1="2"  y1="32" x2="26" y2="14" />
            <line className="speed-line speed-2" pathLength="100" x1="6"  y1="26" x2="24" y2="10" />
            <line className="speed-line speed-3" pathLength="100" x1="0"  y1="36" x2="20" y2="22" />
            <line className="speed-line speed-4" pathLength="100" x1="10" y1="30" x2="28" y2="16" />
          </svg>

          {/* Main star — biggest, leads the formation, flies up-and-right */}
          <span
            className="star-fly"
            style={{
              '--dx': '32px', '--dy': '-12px',
              '--start-rot': '-12deg', '--mid-rot': '8deg', '--end-rot': '24deg',
              '--start-right': '14px', '--start-top': '-8px',
              '--dur': '680ms', '--delay': '0ms',
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2 L14.6 9 L22 9.5 L16.2 14.2 L18.4 21.5 L12 17.5 L5.6 21.5 L7.8 14.2 L2 9.5 L9.4 9 Z" />
            </svg>
          </span>

          {/* Trailing star 1 — medium, slightly behind and below the leader */}
          <span
            className="star-fly"
            style={{
              '--dx': '24px', '--dy': '-5px',
              '--start-rot': '0deg', '--mid-rot': '15deg', '--end-rot': '30deg',
              '--start-right': '24px', '--start-top': '0px',
              '--dur': '660ms', '--delay': '50ms',
            }}
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2 L14.6 9 L22 9.5 L16.2 14.2 L18.4 21.5 L12 17.5 L5.6 21.5 L7.8 14.2 L2 9.5 L9.4 9 Z" />
            </svg>
          </span>

          {/* Trailing star 2 — smallest, further back, slightly above */}
          <span
            className="star-fly"
            style={{
              '--dx': '20px', '--dy': '-15px',
              '--start-rot': '-20deg', '--mid-rot': '0deg', '--end-rot': '20deg',
              '--start-right': '30px', '--start-top': '-13px',
              '--dur': '640ms', '--delay': '90ms',
            }}
          >
            <svg width="7" height="7" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2 L14.6 9 L22 9.5 L16.2 14.2 L18.4 21.5 L12 17.5 L5.6 21.5 L7.8 14.2 L2 9.5 L9.4 9 Z" />
            </svg>
          </span>

          {/* Trailing star 3 — tiny accent dot, far behind */}
          <span
            className="star-fly"
            style={{
              '--dx': '14px', '--dy': '-2px',
              '--start-rot': '5deg', '--mid-rot': '20deg', '--end-rot': '40deg',
              '--start-right': '38px', '--start-top': '4px',
              '--dur': '620ms', '--delay': '130ms',
            }}
          >
            <svg width="6" height="6" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2 L14.6 9 L22 9.5 L16.2 14.2 L18.4 21.5 L12 17.5 L5.6 21.5 L7.8 14.2 L2 9.5 L9.4 9 Z" />
            </svg>
          </span>
        </>
      )}
      {/* Checkbox + accent burst */}
      <div className="relative shrink-0 w-6 h-6">
        <button
          onClick={handleCheckboxClick}
          className={`checkbox absolute inset-0 w-6 h-6 rounded-full border-2 flex items-center justify-center ${leaving ? 'checked' : ''}`}
          style={{ borderColor: leaving ? 'var(--accent)' : 'var(--muted-soft)' }}
          aria-label="Complete"
        >
          {leaving && (
            <svg className="check-pop" width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M3 7.5L6 10.5L11 4.5" stroke="white" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </button>

        {/* Accent burst — 4 tiny lines + 2 tiny dots radiating outward.
            Angles are spread roughly evenly around 360° but skip the right
            side (~0°) so they don't visually compete with the shooting
            stars flying off to the right. Distances and delays varied. */}
        {leaving && (
          <>
            {/* 8 identical gold lines radiating from the checkbox at exact
                45° increments. Same size, same distance, same timing — a
                clean symmetrical burst that reads as a deliberate "ping"
                rather than scattered confetti. */}
            <span className="accent-burst accent-line" style={{ '--angle':    '0deg', '--dist': '14px' }} />
            <span className="accent-burst accent-line" style={{ '--angle':   '45deg', '--dist': '14px' }} />
            <span className="accent-burst accent-line" style={{ '--angle':   '90deg', '--dist': '14px' }} />
            <span className="accent-burst accent-line" style={{ '--angle':  '135deg', '--dist': '14px' }} />
            <span className="accent-burst accent-line" style={{ '--angle':  '180deg', '--dist': '14px' }} />
            <span className="accent-burst accent-line" style={{ '--angle': '-135deg', '--dist': '14px' }} />
            <span className="accent-burst accent-line" style={{ '--angle':  '-90deg', '--dist': '14px' }} />
            <span className="accent-burst accent-line" style={{ '--angle':  '-45deg', '--dist': '14px' }} />
          </>
        )}
      </div>

      {/* Text — clickable target. Same element opens and closes the
          panel (toggle behavior). Renaming happens via a dedicated
          "Change task name" button inside the panel. */}
      <button
        type="button"
        onClick={handleRowClick}
        className="task-body flex-1 min-w-0 text-left"
        aria-expanded={expanded}
        aria-label={expanded ? 'Collapse task details' : 'Expand task details'}
      >
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-base leading-snug">{task.text}</span>
          {isDormant && (
            <span className="text-xs flex items-center gap-1 px-2 py-0.5 rounded-full" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent)' }}>
              <Clock size={10} /> waiting for today
            </span>
          )}
          {/* Detail indicators — small icons signalling that hidden content exists */}
          {!expanded && hasDescription && <FileText size={11} style={{ color: 'var(--muted-soft)' }} />}
          {!expanded && hasLink && <Link2 size={11} style={{ color: 'var(--muted-soft)' }} />}
        </div>
        {isDormant && task.dueDate && (
          <div className="text-xs mt-1 font-mono" style={{ color: 'var(--muted)' }}>
            due {new Date(task.dueDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
          </div>
        )}
      </button>

      {/* Streak */}
      {isRecurring && streak !== null && streak > 0 && (
        <div className={`flex items-center gap-1 ${streakPulse ? 'streak-pulse' : ''}`} style={{ color: 'var(--accent)' }}>
          <span className="text-base leading-none" style={{ filter: 'saturate(1.05)' }}>🔥</span>
          <span className="font-mono text-sm font-medium">{streak}</span>
        </div>
      )}

      {/* Recurring badge if no streak yet */}
      {isRecurring && (streak === null || streak === 0) && (
        <Repeat size={12} className="opacity-30" />
      )}

      {/* Delete (on hover) — hidden when expanded; the panel has its own
          delete option to avoid two affordances meaning different things. */}
      {!expanded && (
        <button
          onClick={(e) => { e.stopPropagation(); onDelete(); }}
          className="row-delete"
          aria-label="Delete task"
          title="Delete this task"
        >
          <Trash2 size={14} strokeWidth={1.7} />
        </button>
      )}
      </div>

      {/* Inline detail panel — appears below the row when expanded */}
      {expanded && (
        <TaskDetailPanel
          task={task}
          isOnce={isOnce}
          onUpdate={onUpdate}
          onDelete={() => { onExpandToggle(); onDelete(); }}
          onClose={() => onExpandToggle()}
        />
      )}
    </li>
  );
}

function EndOfDay({ count }) {
  return (
    <div className="text-center py-12">
      <div className="font-display italic text-2xl mb-2" style={{ color: 'var(--ink)' }}>
        {count} done today.
      </div>
      <div className="text-sm" style={{ color: 'var(--muted)' }}>
        See you tomorrow.
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="text-center py-12">
      <div className="font-display italic text-xl mb-2" style={{ color: 'var(--muted)' }}>
        A blank page.
      </div>
      <div className="text-sm" style={{ color: 'var(--muted-soft)' }}>
        Add the first thing above.
      </div>
    </div>
  );
}

// =============================================================================
// TaskDetailPanel — inline expanded detail for a task. Edit text, description,
// link, and (for one-time tasks) push to a different date. Recurring tasks
// hide the date picker since their schedule is implicit. Dormant tasks show
// their due date as read-only context. All edits commit on blur or Enter.
// =============================================================================
function TaskDetailPanel({ task, isOnce, onUpdate, onDelete, onClose }) {
  const [description, setDescription] = useState(task.description || '');
  const [link, setLink] = useState(task.link || '');
  const [scheduledDate, setScheduledDate] = useState(task.scheduledDate || '');
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(task.text || '');

  // Sync local form state when the task prop changes (e.g. editing another
  // task then re-opening). Cheap because the panel only renders for one
  // task at a time.
  useEffect(() => {
    setDescription(task.description || '');
    setLink(task.link || '');
    setScheduledDate(task.scheduledDate || '');
    setRenaming(false);
    setRenameValue(task.text || '');
  }, [task.id]);

  // Commit helpers — only call onUpdate when the value actually changed,
  // so we don't spam saves on every blur.
  const commitRename = () => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== task.text) {
      onUpdate({ text: trimmed }, `Renamed to "${trimmed}"`);
    } else if (!trimmed) {
      // Don't allow blanks — revert
      setRenameValue(task.text);
    }
    setRenaming(false);
  };
  const cancelRename = () => {
    setRenameValue(task.text || '');
    setRenaming(false);
  };
  const commitDescription = () => {
    if ((description || '') !== (task.description || '')) {
      onUpdate({ description: description.trim() || null });
    }
  };
  const commitLink = () => {
    let v = link.trim();
    // Auto-prepend https:// if user typed a bare domain
    if (v && !/^https?:\/\//i.test(v) && /\./.test(v)) v = 'https://' + v;
    if (v !== (task.link || '')) onUpdate({ link: v || null });
    setLink(v);
  };
  const commitScheduledDate = (newDate) => {
    setScheduledDate(newDate);
    // Build a meaningful undo label so the toast tells the user what happened.
    let undoLabel = null;
    if (newDate && newDate > todayISO()) {
      const niceDate = new Date(newDate + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
      undoLabel = `Pushed "${task.text}" to ${niceDate}`;
    } else if (!newDate && task.scheduledDate) {
      undoLabel = `Brought "${task.text}" back to today`;
    }
    onUpdate({ scheduledDate: newDate || null }, undoLabel);
    // If the user pushed it to a future date, close the expanded view —
    // the task will vanish from today's list and reappear on that date.
    if (newDate && newDate > todayISO()) {
      setTimeout(onClose, 200);
    }
  };

  // Compute a YYYY-MM-DD string N days from today. Used by quick-action
  // buttons (Tomorrow, +3 days, Next week).
  const dateOffsetFromToday = (days) => {
    const d = new Date(todayISO() + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const tomorrowISO = dateOffsetFromToday(1);
  const threeDaysISO = dateOffsetFromToday(3);
  const nextWeekISO = dateOffsetFromToday(7);

  return (
    <div className="task-detail" onClick={(e) => e.stopPropagation()}>
      {/* Rename — collapsed to a pill button by default. Click to reveal
          an input. Blur or Enter commits. Escape cancels. */}
      <div className="task-detail-rename-row">
        {renaming ? (
          <div className="task-detail-rename-active">
            <input
              type="text"
              value={renameValue}
              onChange={e => setRenameValue(e.target.value)}
              onBlur={commitRename}
              onKeyDown={e => {
                if (e.key === 'Enter') e.target.blur();
                if (e.key === 'Escape') cancelRename();
              }}
              className="task-detail-rename-input"
              placeholder="Task name"
              autoFocus
              onFocus={e => e.target.select()}
            />
            <button
              type="button"
              onMouseDown={e => e.preventDefault()}  /* prevent blur stealing the click */
              onClick={cancelRename}
              className="task-detail-rename-cancel"
              aria-label="Cancel rename"
            >
              <X size={11} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setRenaming(true)}
            className="task-detail-rename-button"
          >
            Change task name
          </button>
        )}
      </div>

      {/* Description */}
      <div className="task-detail-field">
        <label className="task-detail-label">
          <FileText size={11} /> Description
        </label>
        <textarea
          value={description}
          onChange={e => setDescription(e.target.value)}
          onBlur={commitDescription}
          placeholder="Add notes, context, or details…"
          rows={3}
          className="task-detail-textarea"
        />
      </div>

      {/* Link */}
      <div className="task-detail-field">
        <label className="task-detail-label">
          <Link2 size={11} /> Link
        </label>
        <div className="task-detail-link-row">
          <input
            type="url"
            value={link}
            onChange={e => setLink(e.target.value)}
            onBlur={commitLink}
            onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}
            placeholder="https://…"
            className="task-detail-input"
          />
          {task.link && (
            <a
              href={task.link}
              target="_blank"
              rel="noopener noreferrer"
              className="task-detail-link-open"
              title="Open link in new tab"
              aria-label="Open link"
            >
              <ExternalLink size={13} />
            </a>
          )}
        </div>
      </div>

      {/* Date control — only meaningful for one-time tasks. Recurring
          tasks have an implicit daily schedule. Dormant tasks have a
          fixed surface date already. */}
      {isOnce && (
        <div className="task-detail-field">
          <label className="task-detail-label">
            <Calendar size={11} /> Do this on
          </label>

          {/* Quick-action presets — fast paths for common reschedules.
              Active state highlights the button if the current scheduled
              date matches the preset's date. */}
          <div className="task-detail-quick-row">
            <button
              onClick={() => commitScheduledDate(tomorrowISO)}
              className={`task-detail-quick ${scheduledDate === tomorrowISO ? 'active' : ''}`}
              title={new Date(tomorrowISO + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' })}
            >
              Tomorrow
            </button>
            <button
              onClick={() => commitScheduledDate(threeDaysISO)}
              className={`task-detail-quick ${scheduledDate === threeDaysISO ? 'active' : ''}`}
              title={new Date(threeDaysISO + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' })}
            >
              +3 days
            </button>
            <button
              onClick={() => commitScheduledDate(nextWeekISO)}
              className={`task-detail-quick ${scheduledDate === nextWeekISO ? 'active' : ''}`}
              title={new Date(nextWeekISO + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' })}
            >
              Next week
            </button>
          </div>

          <div className="task-detail-link-row">
            <input
              type="date"
              value={scheduledDate || todayISO()}
              onChange={e => commitScheduledDate(e.target.value)}
              min={todayISO()}
              className="task-detail-input"
            />
            {scheduledDate && scheduledDate !== todayISO() && (
              <button
                onClick={() => commitScheduledDate('')}
                className="task-detail-pill-action"
                title="Move back to today"
              >
                Bring to today
              </button>
            )}
          </div>
          {scheduledDate && scheduledDate > todayISO() && (
            <p className="task-detail-hint">
              This task will leave today's list and reappear on{' '}
              {new Date(scheduledDate + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}.
            </p>
          )}
        </div>
      )}
      {!isOnce && task.type === 'recurring' && (
        <p className="task-detail-hint">
          Recurring task · resets every day
        </p>
      )}
      {!isOnce && task.type === 'dormant' && task.dueDate && (
        <p className="task-detail-hint">
          Dormant · due {new Date(task.dueDate + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
        </p>
      )}

      {/* Footer — Delete on the left, Close on the right.
          Two distinct affordances: Close collapses the panel without
          changing anything; Delete removes the task entirely. */}
      <div className="task-detail-footer">
        <button onClick={onDelete} className="task-detail-delete" title="Delete this task">
          <Trash2 size={12} strokeWidth={1.7} />
          Delete
        </button>
        <button onClick={onClose} className="task-detail-close">
          Close
        </button>
      </div>
    </div>
  );
}

// =============================================================================
// UndoToast — small bottom-right snackbar that lets the user reverse the last
// destructive action (complete, delete, push to date). Auto-dismisses after
// 6s; clicking Undo restores the previous state snapshot. The progress bar
// at the bottom shows the remaining time visually.
// =============================================================================
function UndoToast({ label, onUndo, onDismiss }) {
  return (
    <div className="undo-toast" role="status" aria-live="polite">
      <div className="undo-toast-progress" />
      <div className="undo-toast-content">
        <span className="undo-toast-label">{label}</span>
        <button onClick={onUndo} className="undo-toast-button">Undo</button>
        <button onClick={onDismiss} className="undo-toast-dismiss" aria-label="Dismiss">
          <X size={12} />
        </button>
      </div>
    </div>
  );
}

// =============================================================================
// DoneDetailPanel — read-only view of a completed entry, with an Unmark button
// to reverse the completion. Shows description, link, completed-at timestamp.
// Different from TaskDetailPanel which is for live tasks; this one is for
// historical entries and is mostly informational.
// =============================================================================
function DoneDetailPanel({ item, onUnmark, onClose }) {
  const completedFull = new Date(item.completedAt).toLocaleString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });

  return (
    <div className="done-detail" onClick={(e) => e.stopPropagation()}>
      {/* Description, if any */}
      {item.description && (
        <div className="done-detail-field">
          <label className="task-detail-label">
            <FileText size={11} /> Description
          </label>
          <div className="done-detail-text">{item.description}</div>
        </div>
      )}

      {/* Link, if any */}
      {item.link && (
        <div className="done-detail-field">
          <label className="task-detail-label">
            <Link2 size={11} /> Link
          </label>
          <a
            href={item.link}
            target="_blank"
            rel="noopener noreferrer"
            className="done-detail-link"
          >
            {item.link}
            <ExternalLink size={11} />
          </a>
        </div>
      )}

      {/* Completed at */}
      <div className="done-detail-field">
        <label className="task-detail-label">
          <Clock size={11} /> Completed
        </label>
        <div className="done-detail-text">{completedFull}</div>
      </div>

      {/* Empty state if there's no description or link to show */}
      {!item.description && !item.link && (
        <p className="task-detail-hint" style={{ marginTop: 0 }}>
          No additional details on this completion.
        </p>
      )}

      {/* Footer — Unmark on left, Close on right */}
      <div className="task-detail-footer">
        <button onClick={onUnmark} className="done-detail-unmark" title="Mark this task as not done">
          <Repeat size={12} strokeWidth={1.7} />
          Unmark complete
        </button>
        <button onClick={onClose} className="task-detail-close">
          Close
        </button>
      </div>
    </div>
  );
}

function CollapsibleSection({ label, open, onToggle, children }) {
  return (
    <div className="mb-4 border-t pt-6" style={{ borderColor: 'var(--border)' }}>
      <button
        onClick={onToggle}
        className="flex items-center gap-2 text-xs uppercase tracking-[0.18em] hover:opacity-100 transition-opacity"
        style={{ color: 'var(--muted)', opacity: open ? 1 : 0.7 }}
      >
        <ChevronDown
          size={14}
          style={{ transform: open ? 'rotate(0deg)' : 'rotate(-90deg)', transition: 'transform 200ms' }}
        />
        {label}
      </button>
      {open && <div className="mt-4 pl-5">{children}</div>}
    </div>
  );
}

// =============================================================================
// CatalogPanel — slide-over showing all completed tasks grouped by day,
// with date-range filters and a fuzzy search. Read-only by design.
// =============================================================================
function CatalogPanel({ catalog, filter, setFilter, search, setSearch, fromDate, setFromDate, toDate, setToDate, onDelete, onClose }) {
  // Close on Escape key for keyboard parity with the close button
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const formatDayHeader = (iso) => {
    const d = new Date(iso + 'T00:00:00');
    const today = new Date(); today.setHours(0,0,0,0);
    const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
    const sameDay = (a, b) => a.toDateString() === b.toDateString();
    if (sameDay(d, today)) return 'Today';
    if (sameDay(d, yesterday)) return 'Yesterday';
    const daysAgo = Math.round((today - d) / 86400000);
    const dateStr = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    if (daysAgo < 7) return dateStr;
    return dateStr + ' · ' + d.toLocaleDateString('en-US', { year: 'numeric' });
  };

  return (
    <>
      <div className="catalog-backdrop" onClick={onClose} />
      <aside className="catalog-panel" role="dialog" aria-label="Completion catalog">
        {/* Header */}
        <div className="catalog-header">
          <div className="flex items-center justify-between mb-1">
            <h2 className="font-body" style={{ fontSize: '1.5rem', fontWeight: 500, letterSpacing: '-0.02em', color: 'var(--ink)' }}>
              Catalog
            </h2>
            <button
              onClick={onClose}
              className="w-7 h-7 rounded-full flex items-center justify-center transition-colors hover:opacity-70"
              style={{ color: 'var(--muted)' }}
              aria-label="Close catalog"
            >
              <X size={16} />
            </button>
          </div>
          <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
            {catalog.totalCount === 0
              ? 'No completed tasks yet.'
              : `${catalog.filteredCount} of ${catalog.totalCount} completed task${catalog.totalCount === 1 ? '' : 's'}`}
          </p>

          {/* Search */}
          {catalog.totalCount > 0 && (
            <div className="relative mb-4">
              <Search
                size={13}
                className="absolute left-1 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--muted-soft)' }}
              />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search completed tasks…"
                className="catalog-search"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute right-0 top-1/2 -translate-y-1/2 p-1 hover:opacity-100 transition-opacity"
                  style={{ color: 'var(--muted)', opacity: 0.6 }}
                  aria-label="Clear search"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )}

          {/* Filter pills */}
          {catalog.totalCount > 0 && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                className={`catalog-filter-pill ${filter === 'all' ? 'active' : ''}`}
                onClick={() => setFilter('all')}
              >All time</button>
              <button
                className={`catalog-filter-pill ${filter === '7d' ? 'active' : ''}`}
                onClick={() => setFilter('7d')}
              >Last 7 days</button>
              <button
                className={`catalog-filter-pill ${filter === 'month' ? 'active' : ''}`}
                onClick={() => setFilter('month')}
              >This month</button>
              <button
                className={`catalog-filter-pill ${filter === 'custom' ? 'active' : ''}`}
                onClick={() => setFilter('custom')}
              >Custom</button>
            </div>
          )}

          {/* Custom date range inputs — only visible when Custom is active */}
          {catalog.totalCount > 0 && filter === 'custom' && (
            <div className="catalog-date-row">
              <div className="catalog-date-field">
                <span className="catalog-date-label">From</span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={e => setFromDate(e.target.value)}
                  max={toDate || undefined}
                  className="catalog-date-input"
                />
              </div>
              <div className="catalog-date-field">
                <span className="catalog-date-label">To</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={e => setToDate(e.target.value)}
                  min={fromDate || undefined}
                  className="catalog-date-input"
                />
              </div>
              {(fromDate || toDate) && (
                <button
                  onClick={() => { setFromDate(''); setToDate(''); }}
                  className="catalog-date-clear"
                  aria-label="Clear date range"
                >
                  <X size={11} />
                  <span>Clear</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="catalog-body">
          {catalog.totalCount === 0 ? (
            <div className="text-center py-16">
              <div className="font-display italic mb-2" style={{ fontSize: '1.25rem', color: 'var(--muted)' }}>
                Nothing to look back on yet.
              </div>
              <div className="text-sm" style={{ color: 'var(--muted-soft)' }}>
                Complete a task and it will appear here.
              </div>
            </div>
          ) : catalog.groups.length === 0 ? (
            <div className="text-center py-16">
              <div className="text-sm" style={{ color: 'var(--muted)' }}>
                No matches for {search ? `"${search}"` : 'this filter'}.
              </div>
            </div>
          ) : (
            catalog.groups.map(group => (
              <div key={group.date}>
                <div className="catalog-day-header">
                  {formatDayHeader(group.date)} · {group.items.length}
                </div>
                {group.items.map((item, idx) => (
                  <div key={`${item.id}-${item.completedAt}-${idx}`} className="catalog-item group">
                    <span className="catalog-item-bullet" />
                    <div className="flex-1 flex items-center gap-2 flex-wrap">
                      <span>{item.text}</span>
                      {item.type === 'recurring' && (
                        <Repeat size={11} style={{ color: 'var(--muted-soft)' }} />
                      )}
                      {item.type === 'dormant' && (
                        <Clock size={11} style={{ color: 'var(--muted-soft)' }} />
                      )}
                    </div>
                    <button
                      onClick={() => onDelete(group.date, item.completedAt)}
                      className="catalog-item-delete"
                      aria-label={`Delete "${item.text}"`}
                      title="Delete this entry"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </aside>
    </>
  );
}

