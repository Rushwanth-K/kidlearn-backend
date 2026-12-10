// consent.js — a parent reads and saves their privacy choices.
// Every route needs a parent login.

const express = require('express');
const router = express.Router();
const db = require('../database');
const { requireParent } = require('../middleware/auth');
const { CURRENT_NOTICE_VERSION, getConsent } = require('../utils/consent');

router.use(requireParent);

// What the app sends back to the parent screen
function describe(c) {
  return {
    current_notice_version: CURRENT_NOTICE_VERSION,
    has_consent: c.hasConsent,
    needs_consent: !c.upToDate,          // true -> show the consent screen
    notice_version: c.noticeVersion,
    study_tracking: c.studyTracking,
    updated_at: c.updatedAt
  };
}

// GET /api/consent — the parent's current choice
router.get('/', async (req, res) => {
  try {
    const c = await getConsent(req.parent.id);
    res.json(describe(c));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/consent — save the parent's choice (always adds a new row, so the history is kept)
// body: { agreed: true, notice_version: "1.0", study_tracking: true | false }
router.post('/', async (req, res) => {
  try {
    const { agreed, notice_version, study_tracking } = req.body;

    if (agreed !== true) {
      return res.status(400).json({ error: 'You need to agree to the privacy notice to continue' });
    }
    if (notice_version !== CURRENT_NOTICE_VERSION) {
      return res.status(400).json({ error: 'The privacy notice was updated. Please read the latest version.' });
    }
    if (typeof study_tracking !== 'boolean') {
      return res.status(400).json({ error: 'study_tracking must be true or false' });
    }

    await db.query(
      'INSERT INTO parent_consents (parent_id, notice_version, study_tracking) VALUES (?, ?, ?)',
      [req.parent.id, CURRENT_NOTICE_VERSION, study_tracking ? 1 : 0]
    );

    const c = await getConsent(req.parent.id);
    res.json(describe(c));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;