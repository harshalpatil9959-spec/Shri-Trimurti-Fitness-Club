import { useEffect, useState } from "react";
import { Calendar, Clock, IndianRupee, Loader2, Trophy, User } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import api from "@/lib/api";
import { formatTime12Hour } from "@/lib/utils";

interface PlayerStatsModalProps {
  phone: string | null;
  customerName?: string;
  onClose: () => void;
}

interface PlayerStatsData {
  summary: {
    name: string;
    phone: string;
    totalBookings: number;
    totalHours: number;
    totalSpent: number;
    lastBookingDate: string | null;
  };
  bySport: Array<{ sport: string; count: number; hours: number }>;
  frequentSlots: Array<{ startTime: string; endTime: string; count: number }>;
  favouriteDay: { dayName: string; count: number; pct: number } | null;
  dayBreakdown: Array<{ day: string; count: number }>;
}

export function PlayerStatsModal({ phone, customerName, onClose }: PlayerStatsModalProps) {
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<PlayerStatsData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!phone) {
      setStats(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .get(`/admin/customers/${encodeURIComponent(phone)}/stats`)
      .then((res) => {
        if (!cancelled) setStats(res.data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err?.response?.data?.error || "Failed to load player stats");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [phone]);

  const maxDayCount = Math.max(
    1,
    ...(stats?.dayBreakdown?.map((d) => d.count) || [1])
  );

  return (
    <Dialog open={Boolean(phone)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-[520px] max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-heading text-lg">
            <User className="w-5 h-5 text-primary" />
            <span>{stats?.summary?.name || customerName || "Player Stats"}</span>
          </DialogTitle>
          {phone && (
            <p className="text-xs font-mono text-muted-foreground">
              +91 {stats?.summary?.phone || phone}
            </p>
          )}
        </DialogHeader>

        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin text-primary" />
            Loading booking history...
          </div>
        ) : error ? (
          <div className="py-8 text-center text-xs text-destructive">{error}</div>
        ) : stats ? (
          <div className="space-y-4 text-xs">
            {/* Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-xl border border-border bg-muted/30 p-3">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground block">
                  Bookings
                </span>
                <span className="text-lg font-bold font-heading text-foreground tabular-nums">
                  {stats.summary.totalBookings}
                </span>
              </div>
              <div className="rounded-xl border border-border bg-muted/30 p-3">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground block">
                  Hours
                </span>
                <span className="text-lg font-bold font-heading text-foreground tabular-nums">
                  {stats.summary.totalHours}h
                </span>
              </div>
              <div className="rounded-xl border border-border bg-muted/30 p-3">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground block">
                  Total Paid
                </span>
                <span className="text-lg font-bold font-heading text-emerald-400 tabular-nums">
                  ₹{stats.summary.totalSpent.toLocaleString("en-IN")}
                </span>
              </div>
              <div className="rounded-xl border border-border bg-muted/30 p-3">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground block">
                  Last Visit
                </span>
                <span className="text-xs font-semibold text-foreground mt-1 block tabular-nums">
                  {stats.summary.lastBookingDate || "—"}
                </span>
              </div>
            </div>

            {stats.summary.totalBookings === 0 ? (
              <p className="text-center text-muted-foreground py-4">
                No confirmed bookings yet for this customer.
              </p>
            ) : (
              <>
                {/* Sport Breakdown */}
                <div className="rounded-xl border border-border bg-card/60 p-3.5 space-y-2.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Trophy className="w-3.5 h-3.5 text-primary" />
                    Bookings by Sport
                  </p>
                  <div className="space-y-2">
                    {stats.bySport.map((s) => {
                      const pct = Math.round((s.count / stats.summary.totalBookings) * 100);
                      return (
                        <div key={s.sport} className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold capitalize text-foreground">
                              {s.sport}
                            </span>
                            <span className="font-mono text-muted-foreground tabular-nums">
                              {s.count} booking{s.count === 1 ? "" : "s"} • {s.hours}h ({pct}%)
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full rounded-full bg-primary"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Frequent Slots & Favourite Day */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-border bg-card/60 p-3.5 space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-primary" />
                      Frequent Slots
                    </p>
                    <div className="space-y-1.5">
                      {stats.frequentSlots.map((sl, i) => (
                        <div
                          key={`${sl.startTime}-${sl.endTime}`}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="font-medium text-foreground tabular-nums">
                            {i + 1}. {formatTime12Hour(sl.startTime)} – {formatTime12Hour(sl.endTime)}
                          </span>
                          <Badge variant="secondary" className="text-[10px] font-mono">
                            {sl.count}x
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-border bg-card/60 p-3.5 space-y-2.5">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-primary" />
                      Favourite Day
                    </p>
                    {stats.favouriteDay && (
                      <div className="flex items-baseline justify-between">
                        <span className="text-base font-bold text-foreground">
                          {stats.favouriteDay.dayName}
                        </span>
                        <span className="text-[11px] text-emerald-400 font-semibold">
                          {stats.favouriteDay.count}x ({stats.favouriteDay.pct}%)
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-7 gap-1 pt-1 items-end h-12">
                      {stats.dayBreakdown.map((d) => {
                        const barH = d.count > 0 ? Math.max(20, Math.round((d.count / maxDayCount) * 100)) : 8;
                        const isFav = stats.favouriteDay?.dayName.startsWith(d.day);
                        return (
                          <div key={d.day} className="flex flex-col items-center gap-1 h-full justify-end">
                            <div
                              className={`w-full rounded-sm ${isFav ? "bg-primary" : d.count > 0 ? "bg-primary/40" : "bg-muted"}`}
                              style={{ height: `${barH}%` }}
                              title={`${d.day}: ${d.count}`}
                            />
                            <span className="text-[9px] text-muted-foreground">{d.day}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
