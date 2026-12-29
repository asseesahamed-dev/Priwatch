import { Download, ArrowRight, KeyRound, Lock, MonitorUp, Plus, ShieldCheck, Smartphone, UserX } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';

export function LandingPage() {
  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col">
      {/* Subtle ambient background gradients */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 h-[420px] w-[680px] -translate-x-1/2 rounded-full bg-indigo-600/15 blur-[120px]" />
        <div className="absolute bottom-0 right-0 h-[300px] w-[400px] rounded-full bg-violet-600/10 blur-[110px]" />
      </div>

      {/* Header */}
      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-6">
        <BrandLogo size="md" />
        <div className="flex items-center gap-2.5">
          <Link
            to="/download"
            className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/35 bg-indigo-500/10 px-3.5 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/20 transition"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download App</span>
          </Link>
          <div className="hidden sm:flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-1.5 text-xs font-medium text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Zero Accounts &middot; Zero Stored History</span>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col items-center justify-center px-5 py-10 sm:py-16">
        <div className="text-center max-w-2xl">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-1 text-xs font-medium text-indigo-300">
            <Lock className="h-3.5 w-3.5" />
            <span>Password-protected private video calls</span>
          </div>

          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-[1.15]">
            Meet privately.
            <br />
            <span className="bg-gradient-to-r from-indigo-400 via-blue-400 to-violet-400 bg-clip-text text-transparent">
              Leave nothing behind.
            </span>
          </h1>

          <p className="mt-4 text-sm sm:text-lg text-slate-400 leading-relaxed">
            Create an instant room with a custom name and password. Talk in real time, share your
            entire screen with system audio, and close the room when you&rsquo;re done &mdash; no
            sign-up required.
          </p>
        </div>

        {/* Two Large Action Options */}
        <div className="mt-10 grid w-full max-w-3xl grid-cols-1 gap-5 sm:grid-cols-2">
          <Link
            to="/create"
            className="group relative flex flex-col justify-between rounded-3xl border border-indigo-500/40 bg-gradient-to-b from-indigo-500/15 to-[#111827] p-7 sm:p-8 shadow-xl shadow-indigo-950/30 transition duration-200 hover:border-indigo-400 hover:-translate-y-0.5 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          >
            <div>
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-lg shadow-indigo-500/30">
                <Plus className="h-7 w-7" strokeWidth={2.5} />
              </div>
              <h2 className="mt-6 text-xl sm:text-2xl font-bold tracking-tight text-white">
                CREATE A ROOM
              </h2>
              <p className="mt-2 text-sm text-slate-300/90 leading-relaxed">
                Choose a custom room name and password, then invite friends straight in as host.
              </p>
            </div>
            <div className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-indigo-300 group-hover:text-indigo-200">
              <span>Start new room</span>
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </div>
          </Link>

          <Link
            to="/join"
            className="group relative flex flex-col justify-between rounded-3xl border border-slate-700/80 bg-[#111827]/90 p-7 sm:p-8 shadow-xl shadow-black/25 transition duration-200 hover:border-slate-500 hover:-translate-y-0.5 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          >
            <div>
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-800 border border-slate-600/60 text-indigo-300">
                <KeyRound className="h-7 w-7" strokeWidth={2.2} />
              </div>
              <h2 className="mt-6 text-xl sm:text-2xl font-bold tracking-tight text-white">
                JOIN A ROOM
              </h2>
              <p className="mt-2 text-sm text-slate-400 leading-relaxed">
                Enter the exact room name, password, and a temporary display name to connect.
              </p>
            </div>
            <div className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-slate-200 group-hover:text-white">
              <span>Enter existing room</span>
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </div>
          </Link>
        </div>

        {/* Key capabilities */}
        <div className="mt-12 grid w-full max-w-3xl grid-cols-1 gap-3 sm:grid-cols-3 text-xs sm:text-sm text-slate-400">
          <div className="flex items-center gap-2.5 rounded-2xl border border-slate-800/80 bg-[#0e1422]/80 px-4 py-3">
            <UserX className="h-4 w-4 shrink-0 text-indigo-400" />
            <span>No login, email, or tracking</span>
          </div>
          <div className="flex items-center gap-2.5 rounded-2xl border border-slate-800/80 bg-[#0e1422]/80 px-4 py-3">
            <MonitorUp className="h-4 w-4 shrink-0 text-indigo-400" />
            <span>Screen share + system audio*</span>
          </div>
          <div className="flex items-center gap-2.5 rounded-2xl border border-slate-800/80 bg-[#0e1422]/80 px-4 py-3">
            <Smartphone className="h-4 w-4 shrink-0 text-indigo-400" />
            <span>Windows &amp; Android browsers</span>
          </div>
        </div>
      </main>

      <footer className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-6 pt-2 text-center text-[11px] text-slate-500 space-y-1">
        <p>*System audio sharing availability depends on browser and operating system support. Rooms are temporary and automatically erased on close.</p>
        <p className="text-slate-400">
          Built by <span className="font-medium text-indigo-300">Assees Ahamed A</span>
        </p>
      </footer>
    </div>
  );
}
