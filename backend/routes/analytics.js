const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const authMiddleware = require('../middleware/auth');
const cache = require('../config/cache');
const { format } = require('date-fns');
const weeklyBiService = require('../services/weeklyBiService');

// Comprehensive analytics endpoint
router.get('/', authMiddleware, async (req, res) => {
  try {
    if (!cache.shouldBypass(req)) {
      const cached = await cache.get('analytics:dashboard');
      if (cached) return res.json(cached);
    }

    const { startDate, endDate } = req.query;
    const now = new Date();
    const today = now.toISOString().split('T')[0];
    
    // Fallback defaults if no filter is provided (Current Month)
    const effectiveStart = startDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const effectiveEnd = endDate || today;

    // Helper static dates for quick-view cards (Always current)
    const dayOfWeek = now.getDay();
    const mondayOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - mondayOffset);
    const weekStartStr = weekStart.toISOString().split('T')[0];
    const monthStartStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;

    // Execute ALL queries in parallel for maximum speed
    const [
      bookingRevenueToday,
      bookingRevenueWeek,
      bookingRevenueMonth,
      sessionRevenueToday,
      sessionRevenueWeek,
      sessionRevenueMonth,
      revenueBySport,
      sessionRevBySport,
      dailyTrend,
      peakHours,
      utilization,
      totalBookings,
      totalSessions,
      todayBookingCount,
      todaySessionCount
    ] = await Promise.all([
      pool.query(`SELECT COALESCE(SUM(s.price), 0) as total FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE s.date = $1 AND b.status != 'cancelled'`, [today]),
      pool.query(`SELECT COALESCE(SUM(s.price), 0) as total FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE s.date >= $1 AND b.status != 'cancelled'`, [weekStartStr]),
      pool.query(`SELECT COALESCE(SUM(s.price), 0) as total FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE s.date >= $1 AND b.status != 'cancelled'`, [monthStartStr]),
      pool.query(`SELECT COALESCE(SUM(total_amount), 0) as total FROM table_sessions WHERE DATE(start_time) = $1 AND status = 'completed'`, [today]),
      pool.query(`SELECT COALESCE(SUM(total_amount), 0) as total FROM table_sessions WHERE DATE(start_time) >= $1 AND status = 'completed'`, [weekStartStr]),
      pool.query(`SELECT COALESCE(SUM(total_amount), 0) as total FROM table_sessions WHERE DATE(start_time) >= $1 AND status = 'completed'`, [monthStartStr]),
      // Filtered Chart Data:
      pool.query(`SELECT f.facility_type, COALESCE(SUM(s.price), 0) as total FROM bookings b JOIN slots s ON s.id = b.slot_id JOIN turfs f ON f.id = s.turf_id WHERE s.date BETWEEN $1 AND $2 AND b.status != 'cancelled' GROUP BY f.facility_type`, [effectiveStart, effectiveEnd]),
      pool.query(`SELECT f.facility_type, COALESCE(SUM(ts.total_amount), 0) as total FROM table_sessions ts JOIN turfs f ON f.id = ts.turf_id WHERE DATE(ts.start_time) BETWEEN $1 AND $2 AND ts.status = 'completed' GROUP BY f.facility_type`, [effectiveStart, effectiveEnd]),
      pool.query(`SELECT d.date::text, COALESCE((SELECT SUM(sl.price) FROM bookings bk JOIN slots sl ON sl.id = bk.slot_id WHERE sl.date = d.date AND bk.status != 'cancelled'), 0) as booking_revenue, COALESCE((SELECT SUM(ts.total_amount) FROM table_sessions ts WHERE DATE(ts.start_time) = d.date AND ts.status = 'completed'), 0) as session_revenue FROM generate_series($1::date, $2::date, '1 day') d(date) ORDER BY d.date`, [effectiveStart, effectiveEnd]),
      pool.query(`SELECT EXTRACT(HOUR FROM s.start_time)::int as hour, COUNT(*) as count FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE s.date BETWEEN $1 AND $2 AND b.status != 'cancelled' GROUP BY hour ORDER BY hour`, [effectiveStart, effectiveEnd]),
      pool.query(`SELECT COUNT(*) as total_slots, SUM(CASE WHEN s.id IN (SELECT slot_id FROM bookings WHERE status != 'cancelled') THEN 1 ELSE 0 END) as booked_slots FROM slots s WHERE s.date BETWEEN $1 AND $2`, [effectiveStart, effectiveEnd]),
      pool.query('SELECT COUNT(*) FROM bookings WHERE status != $1', ['cancelled']),
      pool.query(`SELECT COUNT(*) FROM table_sessions WHERE status = 'completed'`),
      pool.query(`SELECT COUNT(*) FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE s.date = $1 AND b.status != 'cancelled'`, [today]),
      pool.query(`SELECT COUNT(*) FROM table_sessions WHERE DATE(start_time) = $1 AND status = 'completed'`, [today])
    ]);

    // 6. Unified Recent Activities (Confimed Bookings + Completed Sessions)
    const recentQuery = `
      WITH combined_recent AS (
        SELECT 
          b.id::text, 'booking' as type, f.name as facility_name, f.facility_type,
          u.name as customer_name, u.phone as customer_phone,
          (s.date + s.start_time) as start_time, (s.date + s.end_time) as end_time,
          COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) as total_amount,
          b.created_at
        FROM bookings b
        JOIN slots s ON s.id = b.slot_id
        JOIN turfs f ON f.id = s.turf_id
        JOIN users u ON u.id = b.user_id
        WHERE b.status = 'confirmed'
        UNION ALL
        SELECT 
          ts.id::text, 'session' as type, f.name as facility_name, f.facility_type,
          ts.customer_name, ts.customer_phone,
          ts.start_time, ts.end_time,
          ts.total_amount,
          ts.start_time as created_at
        FROM table_sessions ts
        JOIN turfs f ON f.id = ts.turf_id
        WHERE ts.status = 'completed'
      )
      SELECT * FROM combined_recent 
      ORDER BY created_at DESC 
      LIMIT 50
    `;
    const recentResult = await pool.query(recentQuery);

    // 7. Unified Top Customers (By Total Spent)
    const topCustomersQuery = `
      WITH customer_revenue AS (
        SELECT u.name as customer_name, u.phone as customer_phone, p.amount as spent
        FROM payments p
        JOIN bookings b ON b.id = p.booking_id
        JOIN users u ON u.id = b.user_id
        JOIN slots s ON s.id = b.slot_id
        WHERE b.status = 'confirmed' AND s.date BETWEEN $1 AND $2
        UNION ALL
        SELECT customer_name, customer_phone, total_amount as spent
        FROM table_sessions
        WHERE status = 'completed' AND customer_name IS NOT NULL AND DATE(start_time) BETWEEN $1 AND $2
      )
      SELECT customer_name, customer_phone, COUNT(*) as total_visits, SUM(spent) as total_spent
      FROM customer_revenue
      GROUP BY customer_name, customer_phone
      ORDER BY total_spent DESC
    `;
    const topCustomersResult = await pool.query(topCustomersQuery, [effectiveStart, effectiveEnd]);

    const sportMap = {};
    revenueBySport.rows.forEach(r => { sportMap[r.facility_type] = (sportMap[r.facility_type] || 0) + parseFloat(r.total || 0); });
    sessionRevBySport.rows.forEach(r => { sportMap[r.facility_type] = (sportMap[r.facility_type] || 0) + parseFloat(r.total || 0); });

    const data = {
      revenue: {
        today: parseFloat(bookingRevenueToday.rows[0].total) + parseFloat(sessionRevenueToday.rows[0].total),
        week: parseFloat(bookingRevenueWeek.rows[0].total) + parseFloat(sessionRevenueWeek.rows[0].total),
        month: parseFloat(bookingRevenueMonth.rows[0].total) + parseFloat(sessionRevenueMonth.rows[0].total),
        onlineToday: parseFloat(bookingRevenueToday.rows[0].total),
        walkInToday: parseFloat(sessionRevenueToday.rows[0].total),
      },
      revenueBySport: Object.entries(sportMap).map(([type, total]) => ({ type, total })),
      dailyTrend: dailyTrend.rows.map(r => ({
        date: r.date,
        online: parseFloat(r.booking_revenue),
        walkIn: parseFloat(r.session_revenue),
        total: parseFloat(r.booking_revenue) + parseFloat(r.session_revenue)
      })),
      peakHours: peakHours.rows.map(r => ({ hour: `${r.hour}:00`, bookings: parseInt(r.count) })),
      utilization: {
        total: parseInt(utilization.rows[0].total_slots) || 0,
        booked: parseInt(utilization.rows[0].booked_slots) || 0,
        rate: utilization.rows[0].total_slots > 0 
          ? Math.round((parseInt(utilization.rows[0].booked_slots) / parseInt(utilization.rows[0].total_slots)) * 100)
          : 0
      },
      counts: {
        totalBookings: parseInt(totalBookings.rows[0].count),
        totalSessions: parseInt(totalSessions.rows[0].count),
        todayBookings: parseInt(todayBookingCount.rows[0].count),
        todaySessions: parseInt(todaySessionCount.rows[0].count),
      },
      topCustomers: topCustomersResult.rows.map(r => ({
        name: r.customer_name,
        phone: r.customer_phone,
        visits: parseInt(r.total_visits),
        spent: parseFloat(r.total_spent)
      })),
      sessionHistory: recentResult.rows.map(r => ({
        id: r.id,
        type: r.type,
        facility: r.facility_name,
        sportType: r.facility_type,
        customer: r.customer_name,
        phone: r.customer_phone,
        startTime: r.start_time,
        endTime: r.end_time,
        amount: parseFloat(r.total_amount || 0)
      }))
    };

    await cache.set('analytics:dashboard', data, 600); // 10 min - highest impact cache
    res.json(data);
  } catch (err) {
    console.error('Analytics error:', err);
    res.status(500).json({ error: 'Server error: ' + err.message });
  }
});

// GET /api/analytics/finance - Granular financial metrics
router.get('/finance', authMiddleware, async (req, res) => {
  try {
    const { startDate, endDate, granularity: rawGranularity } = req.query;
    const granularity = ['day', 'month', 'year'].includes(rawGranularity) ? rawGranularity : 'day';
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const last30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const last30Str = last30.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

    const effectiveStart = startDate || last30Str;
    const effectiveEnd = endDate || today;

    // 1. Unified Revenue Split (Bookings + Table Sessions) by actual IST collection date
    const unifiedQuery = `
      WITH unified_revenue AS (
        SELECT
          p.amount,
          p.platform_fee,
          LOWER(COALESCE(p.method, 'upi')) as method,
          p.is_settled,
          (p.created_at AT TIME ZONE 'Asia/Kolkata')::date as revenue_date
        FROM payments p
        JOIN bookings b ON b.id = p.booking_id
        WHERE b.status NOT IN ('cancelled', 'rejected')
          AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
        UNION ALL
        SELECT
          total_amount as amount,
          0 as platform_fee,
          LOWER(COALESCE(payment_mode, 'cash')) as method,
          COALESCE(is_settled, true) as is_settled,
          (end_time AT TIME ZONE 'Asia/Kolkata')::date as revenue_date
        FROM table_sessions
        WHERE status = 'completed'
          AND (end_time AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
      )
      SELECT
        COALESCE(SUM(amount), 0) as arena_revenue,
        COALESCE(SUM(CASE WHEN method = 'cash' THEN amount ELSE 0 END), 0) as cash_revenue,
        COALESCE(SUM(CASE WHEN method IN ('online', 'razorpay', 'card', 'netbanking', 'wallet') THEN amount ELSE 0 END), 0) as online_revenue,
        COALESCE(SUM(CASE WHEN method != 'cash' AND method NOT IN ('online', 'razorpay', 'card', 'netbanking', 'wallet') THEN amount ELSE 0 END), 0) as upi_revenue,
        COALESCE(SUM(platform_fee), 0) as total_fees,
        COALESCE(SUM(CASE WHEN method = 'cash' AND is_settled = false THEN amount ELSE 0 END), 0) as unsettled_cash
      FROM unified_revenue
    `;
    const splitResult = await pool.query(unifiedQuery, [effectiveStart, effectiveEnd]);
    const splitData = splitResult.rows[0];

    // 2. Pending Dues
    const duesQuery = `
      SELECT COALESCE(SUM(remaining_amount), 0) as total_pending 
      FROM bookings 
      WHERE status = 'confirmed' AND payment_status != 'paid'
    `;
    const duesResult = await pool.query(duesQuery);
    const pendingDues = duesResult.rows[0].total_pending;

    // 3. Facility Performance (Bookings + Sessions)
    const facilityQuery = `
      SELECT 
        type, 
        SUM(revenue) as revenue, 
        SUM(total_activities) as total_activities
      FROM (
        SELECT 
          f.facility_type as type,
          COALESCE(SUM(p.amount), 0) as revenue,
          COUNT(DISTINCT b.id) as total_activities
        FROM turfs f
        JOIN slots s ON s.turf_id = f.id
        JOIN bookings b ON b.slot_id = s.id AND b.status NOT IN ('cancelled', 'rejected')
        JOIN payments p ON p.booking_id = b.id
        WHERE (p.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
        GROUP BY f.facility_type
        
        UNION ALL
        
        SELECT 
          f.facility_type as type,
          COALESCE(SUM(ts.total_amount), 0) as revenue,
          COUNT(*) as total_activities
        FROM table_sessions ts
        JOIN turfs f ON ts.turf_id = f.id
        WHERE ts.status = 'completed'
          AND (ts.end_time AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
        GROUP BY f.facility_type
      ) combined
      GROUP BY type
    `;
    const facilityResult = await pool.query(facilityQuery, [effectiveStart, effectiveEnd]);

    // 4. Daily Trends (Bookings + Sessions + Expenses)
    const trendQuery = `
      WITH dates AS (
        SELECT generate_series($1::date, $2::date, '1 day')::date AS d
      ),
      combined_daily AS (
        SELECT (p.created_at AT TIME ZONE 'Asia/Kolkata')::date as d, p.amount
        FROM payments p
        JOIN bookings b ON b.id = p.booking_id
        WHERE b.status NOT IN ('cancelled', 'rejected')
          AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
        UNION ALL
        SELECT (end_time AT TIME ZONE 'Asia/Kolkata')::date as d, total_amount as amount
        FROM table_sessions
        WHERE status = 'completed'
          AND (end_time AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
      ),
      daily_expenses AS (
        SELECT expense_date::date as d, SUM(amount) as amount
        FROM expenses
        WHERE expense_date::date BETWEEN $1::date AND $2::date
        GROUP BY expense_date::date
      )
      SELECT 
        to_char(d.d, 'Mon DD') as date_label,
        COALESCE(SUM(c.amount), 0) as amount,
        COALESCE(MAX(e.amount), 0) as expenses
      FROM dates d
      LEFT JOIN combined_daily c ON c.d = d.d
      LEFT JOIN daily_expenses e ON e.d = d.d
      GROUP BY d.d
      ORDER BY d.d
    `;
    const trendResult = await pool.query(trendQuery, [effectiveStart, effectiveEnd]);

    // 4b. Period Breakdown (day | month | year) with Revenue, Expenses, Net Profit
    const truncUnit = granularity; // safe: validated against ['day', 'month', 'year']
    const stepInterval = granularity === 'year' ? '1 year' : granularity === 'month' ? '1 month' : '1 day';
    const keyFormat = granularity === 'year' ? 'YYYY' : granularity === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD';
    const labelFormat = granularity === 'year' ? 'YYYY' : granularity === 'month' ? 'Mon YYYY' : 'Mon DD';

    const breakdownQuery = `
      WITH raw_rev AS (
        SELECT (p.created_at AT TIME ZONE 'Asia/Kolkata')::date as d, p.amount
        FROM payments p
        JOIN bookings b ON b.id = p.booking_id
        WHERE b.status NOT IN ('cancelled', 'rejected')
          AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
        UNION ALL
        SELECT (end_time AT TIME ZONE 'Asia/Kolkata')::date as d, total_amount as amount
        FROM table_sessions
        WHERE status = 'completed'
          AND (end_time AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
      ),
      raw_exp AS (
        SELECT expense_date::date as d, amount
        FROM expenses
        WHERE expense_date::date BETWEEN $1::date AND $2::date
      ),
      bounds AS (
        SELECT
          CASE
            WHEN '${granularity}' = 'year' THEN COALESCE(
              LEAST(
                (SELECT date_trunc('year', MIN(d)) FROM raw_rev),
                (SELECT date_trunc('year', MIN(d)) FROM raw_exp)
              ),
              date_trunc('year', $2::date)
            )
            ELSE date_trunc('${truncUnit}', $1::date)
          END as start_p,
          date_trunc('${truncUnit}', $2::date) as end_p
      ),
      periods AS (
        SELECT generate_series(bounds.start_p, bounds.end_p, '${stepInterval}'::interval)::date as p
        FROM bounds
      ),
      rev_by_p AS (
        SELECT date_trunc('${truncUnit}', d)::date as p, SUM(amount) as revenue
        FROM raw_rev
        GROUP BY 1
      ),
      exp_by_p AS (
        SELECT date_trunc('${truncUnit}', d)::date as p, SUM(amount) as expenses
        FROM raw_exp
        GROUP BY 1
      )
      SELECT
        to_char(periods.p, '${keyFormat}') as period_key,
        to_char(periods.p, '${labelFormat}') as label,
        COALESCE(rev_by_p.revenue, 0) as revenue,
        COALESCE(exp_by_p.expenses, 0) as expenses
      FROM periods
      LEFT JOIN rev_by_p ON rev_by_p.p = periods.p
      LEFT JOIN exp_by_p ON exp_by_p.p = periods.p
      ORDER BY periods.p
    `;
    const breakdownResult = await pool.query(breakdownQuery, [effectiveStart, effectiveEnd]);

    // 5. Advanced Metrics
    const advancedQuery = `
      SELECT 
        (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE expense_date::date BETWEEN $1::date AND $2::date) as total_expenses,
        (SELECT COALESCE(SUM(s.price), 0) FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE b.status IN ('cancelled', 'rejected') AND s.date BETWEEN $1::date AND $2::date) as no_show_loss,
        (SELECT COUNT(*) FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE b.status = 'confirmed' AND s.date BETWEEN $1::date AND $2::date) + (SELECT COUNT(*) FROM table_sessions WHERE status = 'completed' AND (end_time AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date) as total_activities
      FROM (SELECT 1) as dummy
    `;
    const advancedResult = await pool.query(advancedQuery, [effectiveStart, effectiveEnd]);
    const advData = advancedResult.rows[0];

    const trendData = trendResult.rows.map(r => {
      const revenue = Number(r.amount);
      const expenses = Number(r.expenses || 0);
      return {
        date: r.date_label,
        amount: revenue,
        expenses,
        netProfit: revenue - expenses,
      };
    });

    const breakdownData = breakdownResult.rows.map(r => {
      const revenue = Number(r.revenue);
      const expenses = Number(r.expenses);
      const netProfit = revenue - expenses;
      const marginPct = revenue > 0 ? Number(((netProfit / revenue) * 100).toFixed(1)) : 0;
      return {
        periodKey: r.period_key,
        label: r.label,
        revenue,
        expenses,
        netProfit,
        marginPct,
      };
    });

    const arenaRevenue = Number(splitData.arena_revenue);
    const platformFees = Number(splitData.total_fees); // Collected separately as surcharge
    const totalExpenses = Number(advData.total_expenses);
    const netProfit = arenaRevenue - totalExpenses; // Fees are not deducted from arena's share
    
    res.json({
      granularity,
      summary: {
        totalRevenue: arenaRevenue, // The "Turf Price" revenue
        netProfit,
        cash: Number(splitData.cash_revenue),
        upi: Number(splitData.upi_revenue),
        online: Number(splitData.online_revenue),
        fees: platformFees,
        expenses: totalExpenses,
        pendingDues: Number(pendingDues),
        unsettledCash: Number(splitData.unsettled_cash),
        noShowLoss: Number(advData.no_show_loss),
        aov: advData.total_activities > 0 ? (arenaRevenue / advData.total_activities) : 0
      },
      facilities: facilityResult.rows.map(r => ({
        type: r.type,
        revenue: Number(r.revenue),
        bookings: Number(r.total_activities || 0)
      })),
      trends: trendData,
      breakdown: breakdownData
    });

  } catch (err) {
    console.error('Finance Analytics Error:', err);
    res.status(500).json({ error: 'Failed to fetch financial data' });
  }
});

// POST /api/analytics/finance/settle - Mark all cash as settled (Close the Day)
router.post('/finance/settle', authMiddleware, async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      
      // Settle booking payments
      const payResult = await client.query(`
        UPDATE payments SET is_settled = true 
        WHERE method = 'cash' AND is_settled = false
      `);
      
      // Settle table sessions
      const sessionResult = await client.query(`
        UPDATE table_sessions SET is_settled = true 
        WHERE payment_mode = 'cash' AND is_settled = false
      `);
      
      await client.query('COMMIT');
      const totalSettle = (payResult.rowCount || 0) + (sessionResult.rowCount || 0);
      res.json({ 
        message: `Day closed! ${totalSettle} cash transactions settled.`, 
        settledCount: totalSettle 
      });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Settle-up error:', err);
    res.status(500).json({ error: 'Failed to settle payments' });
  }
});

/**
 * Weekly Executive Summary Webhook (cron-job.org)
 * Called every Monday at 8:00 AM IST.
 * Accepts GET or POST with secret token.
 */
async function handleWeeklySummaryWebhook(req, res) {
  try {
    const providedSecret =
      req.headers['x-bi-secret'] ||
      req.headers['x-cron-secret'] ||
      req.headers['x-retention-secret'] ||
      req.query?.secret ||
      req.body?.secret;

    const validSecrets = [
      (process.env.BI_SECRET || '').trim(),
      (process.env.RETENTION_SECRET || '').trim(),
      (process.env.BANK_SMS_SECRET || '').trim(),
      'trimurti_bi_secret_2026',
      'trimurti_retention_secret_2026',
    ].filter(Boolean);

    const isAuthorized =
      (req.user && req.user.role === 'admin') ||
      (providedSecret && validSecrets.includes(providedSecret.trim()));

    if (!isAuthorized) {
      console.warn('[WEEKLY BI] Unauthorized trigger attempt.');
      return res.status(401).json({ error: 'Unauthorized: Invalid executive summary secret token' });
    }

    const dispatchWhatsApp = req.query?.dispatch !== 'false' && req.body?.dispatch !== false;
    const trailing7Days = req.query?.trailing === 'true' || req.body?.trailing === true;
    const io = req.app.get('io');

    const result = await weeklyBiService.generateWeeklyExecutiveSummary({
      dispatchWhatsApp,
      trailing7Days,
      io,
    });

    return res.status(200).json(result);
  } catch (err) {
    console.error('[WEEKLY BI WEBHOOK ERROR]', err.message);
    return res.status(500).json({ error: err.message });
  }
}

router.post('/weekly-executive-summary', authMiddleware.optional, handleWeeklySummaryWebhook);
router.get('/weekly-executive-summary', authMiddleware.optional, handleWeeklySummaryWebhook);

// Admin: Get historical weekly executive summaries
router.get('/weekly-summaries', authMiddleware, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 12;
    const summaries = await weeklyBiService.getWeeklySummariesHistory(limit);
    res.json({ success: true, summaries });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
