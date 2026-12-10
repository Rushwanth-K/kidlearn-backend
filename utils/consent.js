// consent.js — a parent's latest privacy consent.
// Every save adds a new row to parent_consents, so the table is a history,
// and the newest row is the parent's current choice.

const db = require('../database');

// Change this when the privacy notice changes. Parents who agreed to an
// older version count as "not asked yet", so tracking stays off until they agree again.
const CURRENT_NOTICE_VERSION = '1.0';

async function getConsent(parentId) {
  const [rows] = await db.query(
    `SELECT notice_version, study_tracking, created_at
     FROM parent_consents
     WHERE parent_id = ?
     ORDER BY id DESC
     LIMIT 1`,
    [parentId]
  );

  if (rows.length === 0) {
    return {
      hasConsent: false,
      upToDate: false,
      noticeVersion: null,
      studyTracking: false,
      updatedAt: null
    };
  }

  const r = rows[0];
  const upToDate = r.notice_version === CURRENT_NOTICE_VERSION;

  return {
    hasConsent: true,
    upToDate: upToDate,
    noticeVersion: r.notice_version,
    // Tracking counts only when the parent agreed to the CURRENT notice and switched it on
    studyTracking: upToDate && Number(r.study_tracking) === 1,
    updatedAt: r.created_at
  };
}

module.exports = { CURRENT_NOTICE_VERSION, getConsent };