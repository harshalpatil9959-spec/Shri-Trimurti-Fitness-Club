const pool = require('../config/db');
const { normalizeTo10Digits } = require('../utils/phone');

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON_FIRST_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function timeToMinutes(t) {
  if (!t) return 0;
  const parts = String(t).split(':');
  return (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
}

/**
 * Compute comprehensive booking stats for a single player by 10-digit phone.
 */
async function getPlayerStatsByPhone(phone) {
  const phone10 = normalizeTo10Digits(phone);
  if (!phone10 || phone10.length !== 10) return null;

  const [userRes, rowsRes] = await Promise.all([
    pool.query(
      `SELECT name
       FROM users
       WHERE RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g'), 10) = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [phone10]
    ),
    pool.query(
      `SELECT
         t.facility_type AS sport,
         s.date,
         s.start_time,
         s.end_time,
         COALESCE(b.paid_amount, 0) AS paid_amount
       FROM bookings b
       JOIN slots s ON b.slot_id = s.id
       JOIN turfs t ON s.turf_id = t.id
       JOIN users u ON b.user_id = u.id
       WHERE b.status IN ('confirmed', 'completed')
         AND RIGHT(REGEXP_REPLACE(COALESCE(u.phone, ''), '[^0-9]', '', 'g'), 10) = $1
       ORDER BY s.date DESC, s.start_time DESC`,
      [phone10]
    ),
  ]);

  const customerName = userRes.rows[0]?.name || 'Player';
  const rows = rowsRes.rows;

  if (rows.length === 0) {
    return {
      summary: {
        name: customerName,
        phone: phone10,
        totalBookings: 0,
        totalHours: 0,
        totalSpent: 0,
        lastBookingDate: null,
      },
      bySport: [],
      frequentSlots: [],
      favouriteDay: null,
      dayBreakdown: MON_FIRST_ORDER.map((day) => ({ day: day.slice(0, 3), count: 0 })),
    };
  }

  let totalMinutes = 0;
  let totalSpent = 0;
  const sportMap = new Map();
  const slotMap = new Map();
  const dayMap = new Map(DAY_NAMES.map((d) => [d, 0]));

  for (const r of rows) {
    const startMin = timeToMinutes(r.start_time);
    const endMin = timeToMinutes(r.end_time);
    const mins = Math.max(30, endMin > startMin ? endMin - startMin : 60);
    totalMinutes += mins;
    totalSpent += Number(r.paid_amount || 0);

    const sport = r.sport || 'cricket';
    const sp = sportMap.get(sport) || { sport, count: 0, minutes: 0 };
    sp.count += 1;
    sp.minutes += mins;
    sportMap.set(sport, sp);

    const st = String(r.start_time || '').substring(0, 5);
    const et = String(r.end_time || '').substring(0, 5);
    const slotKey = `${st}-${et}`;
    const sl = slotMap.get(slotKey) || { startTime: st, endTime: et, count: 0 };
    sl.count += 1;
    slotMap.set(slotKey, sl);

    const dateStr = typeof r.date === 'string' ? r.date.substring(0, 10) : new Date(r.date).toISOString().split('T')[0];
    const [y, m, d] = dateStr.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const dayName = DAY_NAMES[dow];
    dayMap.set(dayName, (dayMap.get(dayName) || 0) + 1);
  }

  const bySport = Array.from(sportMap.values())
    .map((s) => ({
      sport: s.sport,
      count: s.count,
      hours: Number((s.minutes / 60).toFixed(1)),
    }))
    .sort((a, b) => b.count - a.count);

  const frequentSlots = Array.from(slotMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  let topDay = null;
  for (const [dayName, count] of dayMap.entries()) {
    if (count > 0 && (!topDay || count > topDay.count)) {
      topDay = {
        dayName,
        count,
        pct: Math.round((count / rows.length) * 100),
      };
    }
  }

  const firstDate = rows[0].date;
  const lastBookingDate =
    typeof firstDate === 'string'
      ? firstDate.substring(0, 10)
      : new Date(firstDate).toISOString().split('T')[0];

  return {
    summary: {
      name: customerName,
      phone: phone10,
      totalBookings: rows.length,
      totalHours: Number((totalMinutes / 60).toFixed(1)),
      totalSpent: Math.round(totalSpent),
      lastBookingDate,
    },
    bySport,
    frequentSlots,
    favouriteDay: topDay,
    dayBreakdown: MON_FIRST_ORDER.map((day) => ({
      day: day.slice(0, 3),
      count: dayMap.get(day) || 0,
    })),
  };
}

/**
 * Searchable, paginated Admin customer directory with favourite sport, slot & day.
 */
async function getAdminCustomerDirectory({ search = '', sort = 'bookings', page = 1, limit = 20 }) {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(50, Math.max(5, parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  const cleanSearch = String(search || '').trim();
  const values = [];
  let searchFilter = '';
  if (cleanSearch) {
    values.push(`%${cleanSearch}%`);
    searchFilter = `WHERE (c.name ILIKE $1 OR c.phone ILIKE $1)`;
  }

  const orderClause =
    sort === 'spent'
      ? 'c.total_spent DESC, c.total_bookings DESC'
      : sort === 'recent'
        ? 'c.last_visit DESC NULLS LAST, c.total_bookings DESC'
        : 'c.total_bookings DESC, c.total_spent DESC';

  const baseCte = `
    WITH customer_agg AS (
      SELECT
        RIGHT(REGEXP_REPLACE(COALESCE(u.phone, ''), '[^0-9]', '', 'g'), 10) AS phone,
        MAX(NULLIF(TRIM(u.name), '')) FILTER (WHERE u.name != 'WhatsApp Player') AS real_name,
        MAX(NULLIF(TRIM(u.name), '')) AS any_name,
        COUNT(b.id)::int AS total_bookings,
        COALESCE(SUM(b.paid_amount), 0)::numeric AS total_spent,
        MAX(s.date) AS last_visit
      FROM users u
      JOIN bookings b ON b.user_id = u.id AND b.status IN ('confirmed', 'completed')
      JOIN slots s ON b.slot_id = s.id
      WHERE LENGTH(REGEXP_REPLACE(COALESCE(u.phone, ''), '[^0-9]', '', 'g')) >= 10
      GROUP BY 1
    ),
    enriched AS (
      SELECT
        ca.phone,
        COALESCE(ca.real_name, ca.any_name, 'Player') AS name,
        ca.total_bookings,
        ca.total_spent,
        ca.last_visit,
        (
          SELECT t.facility_type
          FROM bookings b2
          JOIN users u2 ON b2.user_id = u2.id
          JOIN slots s2 ON b2.slot_id = s2.id
          JOIN turfs t ON s2.turf_id = t.id
          WHERE b2.status IN ('confirmed', 'completed')
            AND RIGHT(REGEXP_REPLACE(COALESCE(u2.phone, ''), '[^0-9]', '', 'g'), 10) = ca.phone
          GROUP BY t.facility_type
          ORDER BY COUNT(*) DESC
          LIMIT 1
        ) AS favourite_sport,
        (
          SELECT CONCAT(SUBSTRING(s2.start_time::text, 1, 5), '-', SUBSTRING(s2.end_time::text, 1, 5))
          FROM bookings b2
          JOIN users u2 ON b2.user_id = u2.id
          JOIN slots s2 ON b2.slot_id = s2.id
          WHERE b2.status IN ('confirmed', 'completed')
            AND RIGHT(REGEXP_REPLACE(COALESCE(u2.phone, ''), '[^0-9]', '', 'g'), 10) = ca.phone
          GROUP BY 1
          ORDER BY COUNT(*) DESC
          LIMIT 1
        ) AS frequent_slot,
        (
          SELECT TRIM(TO_CHAR(s2.date, 'FMDay'))
          FROM bookings b2
          JOIN users u2 ON b2.user_id = u2.id
          JOIN slots s2 ON b2.slot_id = s2.id
          WHERE b2.status IN ('confirmed', 'completed')
            AND RIGHT(REGEXP_REPLACE(COALESCE(u2.phone, ''), '[^0-9]', '', 'g'), 10) = ca.phone
          GROUP BY 1
          ORDER BY COUNT(*) DESC
          LIMIT 1
        ) AS favourite_day
      FROM customer_agg ca
    )
    SELECT * FROM enriched c
    ${searchFilter}
  `;

  const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM (${baseCte}) t`, values);
  const total = countRes.rows[0]?.total || 0;

  const listValues = [...values, limitNum, offset];
  const listRes = await pool.query(
    `${baseCte} ORDER BY ${orderClause} LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues
  );

  return {
    customers: listRes.rows.map((r) => ({
      phone: r.phone,
      name: r.name,
      totalBookings: r.total_bookings,
      totalSpent: Math.round(Number(r.total_spent || 0)),
      lastVisit:
        r.last_visit
          ? typeof r.last_visit === 'string'
            ? r.last_visit.substring(0, 10)
            : new Date(r.last_visit).toISOString().split('T')[0]
          : null,
      favouriteSport: r.favourite_sport || null,
      frequentSlot: r.frequent_slot || null,
      favouriteDay: r.favourite_day || null,
    })),
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages: Math.max(1, Math.ceil(total / limitNum)),
    },
  };
}

module.exports = {
  getPlayerStatsByPhone,
  getAdminCustomerDirectory,
};
