const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = 5173;
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'turfdb.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function hashPassword(pw) {
  return crypto.createHash('sha256').update(pw + '_turf_salt_2026').digest('hex');
}

function defaultDb() {
  return {
    config: {
      turfName: 'Arena 24x7',
      tagline: '24-Hour Private Floodlit Turf & Matchmaking Hub',
      baseHourlyRate: 1200,
      peakHourlyRate: 1600,
      peakStartHour: 18,
      peakEndHour: 23,
      advancePercent: 25,
      upiId: 'arena24x7@upi',
      merchantName: 'Arena 24x7 Sports',
      inviteCode: 'TURF-VIP-2026'
    },
    users: [
      {
        id: 'u-admin-1',
        name: 'Arena Owner',
        email: 'admin@turfarena.com',
        phone: '9876543210',
        role: 'ADMIN',
        passwordHash: hashPassword('Admin@1234'),
        createdAt: new Date().toISOString()
      }
    ],
    sessions: {},
    holds: [],
    bookings: [],
    blocks: [],
    payments: []
  };
}

function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    const init = defaultDb();
    fs.writeFileSync(DB_FILE, JSON.stringify(init, null, 2), 'utf8');
    return init;
  }
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    const init = defaultDb();
    fs.writeFileSync(DB_FILE, JSON.stringify(init, null, 2), 'utf8');
    return init;
  }
}

function saveDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

function cleanExpiredHolds(db) {
  const now = Date.now();
  db.holds = db.holds.filter(h => h.expiresAt > now);
}

function getHourRate(config, hour) {
  if (hour >= config.peakStartHour && hour <= config.peakEndHour) {
    return Number(config.peakHourlyRate);
  }
  return Number(config.baseHourlyRate);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
      if (body.length > 2e6) req.destroy();
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function getAuthUser(req, db) {
  const auth = req.headers['authorization'] || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || !db.sessions[token]) return null;
  const userId = db.sessions[token];
  return db.users.find(u => u.id === userId) || null;
}

function generateBookingCode() {
  return 'TRF-' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = parsedUrl.pathname;
  const method = req.method;

  try {
    if (pathname.startsWith('/api/')) {
      const db = loadDb();
      cleanExpiredHolds(db);

      // PUBLIC CONFIG
      if (pathname === '/api/config' && method === 'GET') {
        return sendJson(res, 200, {
          turfName: db.config.turfName,
          tagline: db.config.tagline,
          baseHourlyRate: db.config.baseHourlyRate,
          peakHourlyRate: db.config.peakHourlyRate,
          peakStartHour: db.config.peakStartHour,
          peakEndHour: db.config.peakEndHour,
          advancePercent: db.config.advancePercent,
          upiId: db.config.upiId,
          merchantName: db.config.merchantName
        });
      }

      // REGISTER
      if (pathname === '/api/auth/register' && method === 'POST') {
        const body = await parseBody(req);
        const name = (body.name || '').trim();
        const email = (body.email || '').trim().toLowerCase();
        const phone = (body.phone || '').trim();
        const password = body.password || '';
        const inviteCode = (body.inviteCode || '').trim();

        if (!name || !email || !phone || !password) {
          return sendJson(res, 400, { error: 'All fields are required.' });
        }
        if (inviteCode !== db.config.inviteCode) {
          return sendJson(res, 403, { error: 'Invalid private invite code.' });
        }
        if (db.users.some(u => u.email === email)) {
          return sendJson(res, 409, { error: 'Email already registered.' });
        }

        const user = {
          id: 'u-' + crypto.randomBytes(4).toString('hex'),
          name,
          email,
          phone,
          role: 'PLAYER',
          passwordHash: hashPassword(password),
          createdAt: new Date().toISOString()
        };
        db.users.push(user);
        const token = crypto.randomBytes(24).toString('hex');
        db.sessions[token] = user.id;
        saveDb(db);
        return sendJson(res, 201, {
          token,
          user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role }
        });
      }

      // LOGIN
      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await parseBody(req);
        const email = (body.email || '').trim().toLowerCase();
        const password = body.password || '';
        const user = db.users.find(u => u.email === email && u.passwordHash === hashPassword(password));
        if (!user) {
          return sendJson(res, 401, { error: 'Invalid email or password.' });
        }
        const token = crypto.randomBytes(24).toString('hex');
        db.sessions[token] = user.id;
        saveDb(db);
        return sendJson(res, 200, {
          token,
          user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role }
        });
      }

      // ME
      if (pathname === '/api/auth/me' && method === 'GET') {
        const user = getAuthUser(req, db);
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        return sendJson(res, 200, {
          user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role }
        });
      }

      // SLOTS FOR DATE
      if (pathname === '/api/slots' && method === 'GET') {
        const date = parsedUrl.searchParams.get('date') || new Date().toISOString().slice(0, 10);
        const user = getAuthUser(req, db);
        const slots = [];
        for (let h = 0; h < 24; h++) {
          const isPeak = h >= db.config.peakStartHour && h <= db.config.peakEndHour;
          const rate = getHourRate(db.config, h);
          const block = db.blocks.find(b => b.date === date && b.hours.includes(h));
          const booking = db.bookings.find(
            b => b.date === date && b.hours.includes(h) && ['PENDING_UPI', 'RESERVED_ADVANCE', 'COMPLETED'].includes(b.status)
          );
          const hold = db.holds.find(hl => hl.date === date && hl.hours.includes(h));

          let status = 'AVAILABLE';
          let label = 'Available';
          let holdByMe = false;

          if (block) {
            status = 'BLOCKED';
            label = block.reason || 'Admin Blocked';
          } else if (booking) {
            status = booking.status === 'PENDING_UPI' ? 'PENDING_VERIFICATION' : 'BOOKED';
            label = booking.status === 'PENDING_UPI' ? 'UPI Verification Pending' : 'Reserved';
          } else if (hold) {
            holdByMe = !!(user && hold.userId === user.id);
            status = holdByMe ? 'HELD_BY_ME' : 'LOCKED';
            label = holdByMe ? 'Held by You (5m)' : 'Slot Locked';
          }

          slots.push({
            hour: h,
            timeLabel: `${String(h).padStart(2, '0')}:00 - ${String((h + 1) % 24).padStart(2, '0')}:00`,
            isPeak,
            rate,
            status,
            label,
            holdByMe
          });
        }
        saveDb(db);
        return sendJson(res, 200, { date, config: db.config, slots });
      }

      // LOCK SLOTS (5-MINUTE HOLD)
      if (pathname === '/api/bookings/lock' && method === 'POST') {
        const user = getAuthUser(req, db);
        if (!user) return sendJson(res, 401, { error: 'Please log in first.' });
        const body = await parseBody(req);
        const date = body.date;
        const hours = Array.isArray(body.hours) ? [...new Set(body.hours.map(Number))].sort((a, b) => a - b) : [];

        if (!date || hours.length === 0) {
          return sendJson(res, 400, { error: 'Select at least one hourly slot.' });
        }

        // Remove previous hold by this user
        db.holds = db.holds.filter(h => h.userId !== user.id);

        for (const h of hours) {
          if (h < 0 || h > 23) return sendJson(res, 400, { error: 'Invalid hour selected.' });
          const blocked = db.blocks.some(b => b.date === date && b.hours.includes(h));
          const booked = db.bookings.some(
            b => b.date === date && b.hours.includes(h) && ['PENDING_UPI', 'RESERVED_ADVANCE', 'COMPLETED'].includes(b.status)
          );
          const held = db.holds.some(hl => hl.date === date && hl.hours.includes(h));
          if (blocked || booked || held) {
            return sendJson(res, 409, { error: `Slot ${String(h).padStart(2, '0')}:00 is no longer available.` });
          }
        }

        const totalAmount = hours.reduce((sum, h) => sum + getHourRate(db.config, h), 0);
        const advanceAmount = Math.round((totalAmount * Number(db.config.advancePercent)) / 100);
        const balanceDue = totalAmount - advanceAmount;

        const hold = {
          id: 'hold-' + crypto.randomBytes(4).toString('hex'),
          userId: user.id,
          date,
          hours,
          totalAmount,
          advanceAmount,
          balanceDue,
          expiresAt: Date.now() + 5 * 60 * 1000
        };
        db.holds.push(hold);
        saveDb(db);

        const upiUri = `upi://pay?pa=${encodeURIComponent(db.config.upiId)}&pn=${encodeURIComponent(db.config.merchantName)}&am=${advanceAmount}&cu=INR&tn=${encodeURIComponent('Turf Advance ' + date)}`;
        return sendJson(res, 200, { hold, upiUri, upiId: db.config.upiId, merchantName: db.config.merchantName });
      }

      // CONFIRM BOOKING AFTER UPI SCAN
      if (pathname === '/api/bookings/confirm' && method === 'POST') {
        const user = getAuthUser(req, db);
        if (!user) return sendJson(res, 401, { error: 'Please log in first.' });
        const body = await parseBody(req);
        const holdId = body.holdId;
        const utrNumber = (body.utrNumber || '').trim();

        if (!utrNumber || utrNumber.length < 4) {
          return sendJson(res, 400, { error: 'Enter a valid UPI Transaction ID / UTR (at least 4 characters).' });
        }

        const holdIndex = db.holds.findIndex(h => h.id === holdId && h.userId === user.id);
        if (holdIndex === -1) {
          return sendJson(res, 410, { error: 'Slot lock expired or not found. Please select slots again.' });
        }

        const hold = db.holds[holdIndex];
        // Double-check no conflict
        for (const h of hold.hours) {
          const conflict = db.bookings.some(
            b => b.date === hold.date && b.hours.includes(h) && ['PENDING_UPI', 'RESERVED_ADVANCE', 'COMPLETED'].includes(b.status)
          );
          if (conflict) {
            return sendJson(res, 409, { error: 'One of the slots was just taken.' });
          }
        }

        const booking = {
          id: 'bk-' + crypto.randomBytes(4).toString('hex'),
          bookingCode: generateBookingCode(),
          userId: user.id,
          playerName: user.name,
          playerEmail: user.email,
          playerPhone: user.phone,
          date: hold.date,
          hours: hold.hours,
          totalAmount: hold.totalAmount,
          advanceAmount: hold.advanceAmount,
          balanceDue: hold.balanceDue,
          utrNumber,
          status: 'PENDING_UPI',
          createdAt: new Date().toISOString()
        };

        db.bookings.push(booking);
        db.holds.splice(holdIndex, 1);

        db.payments.push({
          id: 'PAY-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
          bookingId: booking.id,
          bookingCode: booking.bookingCode,
          playerName: user.name,
          playerPhone: user.phone,
          bookingDate: booking.date,
          paymentType: 'ONLINE_ADVANCE',
          paymentMethod: 'UPI (' + utrNumber + ')',
          amount: booking.advanceAmount,
          status: 'PENDING_VERIFICATION',
          createdAt: new Date().toISOString()
        });

        saveDb(db);
        return sendJson(res, 201, { booking });
      }

      // PLAYER MY BOOKINGS
      if (pathname === '/api/bookings/my' && method === 'GET') {
        const user = getAuthUser(req, db);
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        const list = db.bookings
          .filter(b => b.userId === user.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return sendJson(res, 200, list);
      }

      // CANCEL BOOKING
      if (pathname.startsWith('/api/bookings/') && pathname.endsWith('/cancel') && method === 'POST') {
        const user = getAuthUser(req, db);
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        const id = pathname.split('/')[3];
        const bk = db.bookings.find(b => b.id === id && (b.userId === user.id || user.role === 'ADMIN'));
        if (!bk) return sendJson(res, 404, { error: 'Booking not found.' });
        if (!['PENDING_UPI', 'RESERVED_ADVANCE'].includes(bk.status)) {
          return sendJson(res, 400, { error: 'Cannot cancel a completed or closed booking.' });
        }
        bk.status = 'CANCELLED';
        const advPay = db.payments.find(p => p.bookingId === bk.id && p.paymentType === 'ONLINE_ADVANCE');
        if (advPay && advPay.status === 'CAPTURED') {
          db.payments.push({
            id: 'PAY-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
            bookingId: bk.id,
            bookingCode: bk.bookingCode,
            playerName: bk.playerName,
            playerPhone: bk.playerPhone,
            bookingDate: bk.date,
            paymentType: 'REFUND',
            paymentMethod: 'UPI_REFUND',
            amount: bk.advanceAmount,
            status: 'REFUNDED',
            createdAt: new Date().toISOString()
          });
        }
        saveDb(db);
        return sendJson(res, 200, { booking: bk });
      }

      // ================= ADMIN ROUTES =================
      const adminUser = getAuthUser(req, db);
      if (pathname.startsWith('/api/admin/')) {
        if (!adminUser || adminUser.role !== 'ADMIN') {
          return sendJson(res, 403, { error: 'Admin access required.' });
        }
      }

      // ADMIN: UPDATE CONFIG
      if (pathname === '/api/admin/config' && method === 'PUT') {
        const body = await parseBody(req);
        if (body.turfName) db.config.turfName = String(body.turfName).trim();
        if (body.tagline) db.config.tagline = String(body.tagline).trim();
        if (body.baseHourlyRate !== undefined) db.config.baseHourlyRate = Number(body.baseHourlyRate);
        if (body.peakHourlyRate !== undefined) db.config.peakHourlyRate = Number(body.peakHourlyRate);
        if (body.peakStartHour !== undefined) db.config.peakStartHour = Number(body.peakStartHour);
        if (body.peakEndHour !== undefined) db.config.peakEndHour = Number(body.peakEndHour);
        if (body.advancePercent !== undefined) db.config.advancePercent = Number(body.advancePercent);
        if (body.upiId) db.config.upiId = String(body.upiId).trim();
        if (body.merchantName) db.config.merchantName = String(body.merchantName).trim();
        if (body.inviteCode) db.config.inviteCode = String(body.inviteCode).trim();
        saveDb(db);
        return sendJson(res, 200, db.config);
      }

      if (pathname === '/api/admin/config' && method === 'GET') {
        return sendJson(res, 200, db.config);
      }

      // ADMIN: ALL BOOKINGS (OPTIONAL DATE FILTER)
      if (pathname === '/api/admin/bookings' && method === 'GET') {
        const date = parsedUrl.searchParams.get('date');
        let list = [...db.bookings];
        if (date) list = list.filter(b => b.date === date);
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return sendJson(res, 200, list);
      }

      // ADMIN: VERIFY UPI ADVANCE
      if (pathname.match(/^\/api\/admin\/bookings\/[^/]+\/verify-upi$/) && method === 'POST') {
        const id = pathname.split('/')[4];
        const bk = db.bookings.find(b => b.id === id);
        if (!bk) return sendJson(res, 404, { error: 'Booking not found.' });
        bk.status = 'RESERVED_ADVANCE';
        const pay = db.payments.find(p => p.bookingId === bk.id && p.paymentType === 'ONLINE_ADVANCE');
        if (pay) pay.status = 'CAPTURED';
        saveDb(db);
        return sendJson(res, 200, bk);
      }

      // ADMIN: CHECK-IN & COLLECT REMAINING BALANCE
      if (pathname.match(/^\/api\/admin\/checkin\/[^/]+$/) && method === 'POST') {
        const id = pathname.split('/')[4];
        const body = await parseBody(req);
        const methodUsed = (body.paymentMethod || 'CASH').toUpperCase();
        const bk = db.bookings.find(b => b.id === id);
        if (!bk) return sendJson(res, 404, { error: 'Booking not found.' });

        // Auto-capture advance if not yet verified
        const advPay = db.payments.find(p => p.bookingId === bk.id && p.paymentType === 'ONLINE_ADVANCE');
        if (advPay && advPay.status !== 'CAPTURED') advPay.status = 'CAPTURED';

        if (bk.balanceDue > 0) {
          db.payments.push({
            id: 'PAY-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
            bookingId: bk.id,
            bookingCode: bk.bookingCode,
            playerName: bk.playerName,
            playerPhone: bk.playerPhone,
            bookingDate: bk.date,
            paymentType: 'ON_GROUND_BALANCE',
            paymentMethod: methodUsed,
            amount: bk.balanceDue,
            status: 'CAPTURED',
            createdAt: new Date().toISOString()
          });
        }
        bk.balanceDue = 0;
        bk.status = 'COMPLETED';
        bk.checkedInAt = new Date().toISOString();
        saveDb(db);
        return sendJson(res, 200, bk);
      }

      // ADMIN: NO-SHOW
      if (pathname.match(/^\/api\/admin\/bookings\/[^/]+\/no-show$/) && method === 'POST') {
        const id = pathname.split('/')[4];
        const bk = db.bookings.find(b => b.id === id);
        if (!bk) return sendJson(res, 404, { error: 'Booking not found.' });
        bk.status = 'NO_SHOW';
        saveDb(db);
        return sendJson(res, 200, bk);
      }

      // ADMIN: BLOCK / UNBLOCK SLOTS
      if (pathname === '/api/admin/blocks' && method === 'POST') {
        const body = await parseBody(req);
        const date = body.date;
        const hours = Array.isArray(body.hours) ? body.hours.map(Number) : [];
        const reason = (body.reason || 'Maintenance / Private Event').trim();
        if (!date || hours.length === 0) return sendJson(res, 400, { error: 'Date and hours required.' });

        const block = {
          id: 'blk-' + crypto.randomBytes(4).toString('hex'),
          date,
          hours,
          reason,
          createdAt: new Date().toISOString()
        };
        db.blocks.push(block);
        saveDb(db);
        return sendJson(res, 201, block);
      }

      if (pathname === '/api/admin/blocks' && method === 'DELETE') {
        const date = parsedUrl.searchParams.get('date');
        const hour = Number(parsedUrl.searchParams.get('hour'));
        db.blocks.forEach(b => {
          if (b.date === date) {
            b.hours = b.hours.filter(h => h !== hour);
          }
        });
        db.blocks = db.blocks.filter(b => b.hours.length > 0);
        saveDb(db);
        return sendJson(res, 200, { message: 'Slot unblocked' });
      }

      // ADMIN: LEDGER SUMMARY
      if (pathname === '/api/admin/ledger' && method === 'GET') {
        let onlineAdvanceCollected = 0;
        let onGroundCashCollected = 0;
        let onGroundUpiCollected = 0;
        let totalRefunded = 0;

        for (const p of db.payments) {
          if (p.status === 'CAPTURED') {
            if (p.paymentType === 'ONLINE_ADVANCE') onlineAdvanceCollected += Number(p.amount);
            else if (p.paymentType === 'ON_GROUND_BALANCE') {
              if (p.paymentMethod === 'UPI') onGroundUpiCollected += Number(p.amount);
              else onGroundCashCollected += Number(p.amount);
            }
          } else if (p.status === 'REFUNDED') {
            totalRefunded += Number(p.amount);
          }
        }

        const pendingDues = db.bookings
          .filter(b => ['PENDING_UPI', 'RESERVED_ADVANCE'].includes(b.status))
          .reduce((sum, b) => sum + Number(b.balanceDue), 0);

        const netTotalRevenue = onlineAdvanceCollected + onGroundCashCollected + onGroundUpiCollected - totalRefunded;

        return sendJson(res, 200, {
          onlineAdvanceCollected,
          onGroundCashCollected,
          onGroundUpiCollected,
          pendingDues,
          totalRefunded,
          netTotalRevenue,
          totalBookings: db.bookings.filter(b => ['RESERVED_ADVANCE', 'COMPLETED'].includes(b.status)).length,
          transactions: [...db.payments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        });
      }

      // ADMIN: CSV EXPORT
      if (pathname === '/api/admin/ledger/export' && method === 'GET') {
        const header = 'Payment ID,Booking Code,Player Name,Phone,Booking Date,Payment Type,Method,Amount,Status,Timestamp\n';
        const rows = db.payments.map(p =>
          [p.id, p.bookingCode, `"${p.playerName}"`, p.playerPhone, p.bookingDate, p.paymentType, `"${p.paymentMethod}"`, p.amount, p.status, p.createdAt].join(',')
        );
        const csv = header + rows.join('\n');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="turf-ledger-${new Date().toISOString().slice(0, 10)}.csv"`
        });
        return res.end(csv);
      }

      return sendJson(res, 404, { error: 'API route not found' });
    }

    // STATIC FRONTEND FILES
    let filePath = pathname === '/' ? path.join(PUBLIC_DIR, 'index.html') : path.join(PUBLIC_DIR, pathname);
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    }
    const ext = path.extname(filePath);
    const mime = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json',
      '.svg': 'image/svg+xml'
    }[ext] || 'application/octet-stream';

    res.writeHead(200, { 'Content-Type': mime });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

server.listen(PORT, () => {
  console.log('');
  console.log('=====================================================');
  console.log('  ARENA 24x7 TURF BOOKING SYSTEM IS LIVE!');
  console.log(`  Open in Brave/Chrome: http://localhost:${PORT}`);
  console.log('  Admin Login: admin@turfarena.com / Admin@1234');
  console.log('  Invite Code: TURF-VIP-2026');
  console.log('=====================================================');
  console.log('');
});
