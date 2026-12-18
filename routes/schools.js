// schools.js — school registration.
// Registering a school creates the school as PENDING together with its admin account
// (a teacher with role 'admin' and status 'active'). The owner approves the school later.

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../database');

// Standards in order, so "from" can be checked against "to"
const STANDARDS = ['LKG', 'UKG', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
const BOARDS = ['State Board', 'CBSE', 'ICSE', 'Other'];
const MEDIUMS = ['Tamil', 'English', 'Tamil and English', 'Other'];

// Trim and collapse extra spaces
function clean(value) {
  return String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
}

// Accepts 9876543210, +91 98765 43210, 09876543210 ... returns 10 digits, or '' if invalid
function cleanPhone(raw) {
  let digits = String(raw || '').replace(/[\s\-()]/g, '');
  digits = digits.replace(/^\+91/, '').replace(/^91(?=[6-9]\d{9}$)/, '').replace(/^0/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : '';
}

// POST /api/schools/register — register a school and its admin account in one step
router.post('/register', async (req, res) => {
  try {
    const body = req.body || {};

    // ---- School ID: letters, numbers, underscore, 3-50 characters, stored in CAPITALS ----
    const rawSchoolId = String(body.school_id || '').trim();
    if (!/^[A-Za-z0-9_]{3,50}$/.test(rawSchoolId)) {
      return res.status(400).json({
        error: 'School ID must be 3 to 50 characters: letters, numbers and underscores only (no spaces)'
      });
    }
    const schoolId = rawSchoolId.toUpperCase();

    // ---- School details ----
    const schoolName = clean(body.school_name);
    if (schoolName.length < 2 || schoolName.length > 150) {
      return res.status(400).json({ error: 'School name is required (2 to 150 characters)' });
    }

    const address = clean(body.address);
    if (address.length < 5 || address.length > 255) {
      return res.status(400).json({ error: 'Address is required (5 to 255 characters)' });
    }

    const city = clean(body.city);
    if (city.length < 2 || city.length > 80) {
      return res.status(400).json({ error: 'City is required (2 to 80 characters)' });
    }

    const state = clean(body.state) || null;
    if (state && state.length > 80) {
      return res.status(400).json({ error: 'State is too long (maximum 80 characters)' });
    }

    const pincode = String(body.pincode || '').trim() || null;
    if (pincode && !/^[1-9][0-9]{5}$/.test(pincode)) {
      return res.status(400).json({ error: 'PIN code must be 6 digits' });
    }

    const contactPhone = cleanPhone(body.contact_phone);
    if (!contactPhone) {
      return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number' });
    }

    // ---- Standards: a range, e.g. LKG to 5 ----
    const standardFrom = String(body.standard_from || '').trim().toUpperCase();
    const standardTo = String(body.standard_to || '').trim().toUpperCase();
    const fromIndex = STANDARDS.indexOf(standardFrom);
    const toIndex = STANDARDS.indexOf(standardTo);
    if (fromIndex === -1 || toIndex === -1) {
      return res.status(400).json({ error: 'Please choose the lowest and highest standard (LKG to 12)' });
    }
    if (fromIndex > toIndex) {
      return res.status(400).json({ error: 'The lowest standard cannot be above the highest standard' });
    }

    // ---- Optional: board and medium ----
    const board = clean(body.board) || null;
    if (board && !BOARDS.includes(board)) {
      return res.status(400).json({ error: 'Please choose a board from the list' });
    }
    const medium = clean(body.medium) || null;
    if (medium && !MEDIUMS.includes(medium)) {
      return res.status(400).json({ error: 'Please choose a medium from the list' });
    }

    // ---- Admin account ----
    const adminName = clean(body.admin_name);
    if (adminName.length < 2 || adminName.length > 100) {
      return res.status(400).json({ error: 'Admin name is required (2 to 100 characters)' });
    }

    const adminEmail = String(body.admin_email || '').trim();
    if (adminEmail.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
      return res.status(400).json({ error: 'Please enter a valid admin email' });
    }

    const adminPassword = String(body.admin_password || '');
    if (adminPassword.length < 8) {
      return res.status(400).json({ error: 'Admin password must be at least 8 characters' });
    }
    if (adminPassword.length > 72) {
      return res.status(400).json({ error: 'Admin password is too long (maximum 72 characters)' });
    }

    // ---- Duplicate checks BEFORE anything is saved ----
    const [existingSchool] = await db.query(
      'SELECT id FROM schools WHERE LOWER(school_id) = LOWER(?)', [schoolId]
    );
    if (existingSchool.length > 0) {
      return res.status(400).json({
        error: 'This school ID is already taken by another school. Please choose a different one.'
      });
    }

    const [existingTeacher] = await db.query(
      'SELECT id FROM teachers WHERE email = ?', [adminEmail]
    );
    if (existingTeacher.length > 0) {
      return res.status(400).json({ error: 'This email is already registered' });
    }

    // Hash first, so a hashing problem can never leave a half-created school behind
    const hashedPassword = await bcrypt.hash(adminPassword, 10);

    // ---- Create the school as PENDING ----
    const [schoolResult] = await db.query(
      `INSERT INTO schools
         (school_id, status, school_name, address, city, state, pincode, contact_phone,
          standard_from, standard_to, board, medium)
       VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [schoolId, schoolName, address, city, state, pincode, contactPhone,
       standardFrom, standardTo, board, medium]
    );
    const schoolDbId = schoolResult.insertId;

    // ---- Create the admin teacher (active at once, so they can create classes) ----
    let adminResult;
    try {
      [adminResult] = await db.query(
        `INSERT INTO teachers (name, email, password, school_id, role, status)
         VALUES (?, ?, ?, ?, 'admin', 'active')`,
        [adminName, adminEmail, hashedPassword, schoolId]
      );
    } catch (teacherError) {
      // Undo the school we just created, so no orphan school row is left
      try {
        await db.query('DELETE FROM schools WHERE id = ?', [schoolDbId]);
      } catch (cleanupError) {
        console.log('SCHOOL CLEANUP ERROR:', cleanupError.message);
      }
      if (teacherError.code === 'ER_DUP_ENTRY') {
        return res.status(400).json({ error: 'This email is already registered' });
      }
      throw teacherError;
    }

    res.json({
      message: 'School registered. It is waiting for approval.',
      schoolDbId: schoolDbId,
      schoolId: schoolId,
      adminId: adminResult.insertId,
      status: 'pending'
    });

  } catch (error) {
    // Two people registering the same ID at the same moment
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({
        error: 'This school ID is already taken by another school. Please choose a different one.'
      });
    }
    console.log('SCHOOL REGISTER ERROR:', error.message);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

// GET /api/schools/check/:schoolId — is this school ID still available? (live check in the form)
router.get('/check/:schoolId', async (req, res) => {
  try {
    const { schoolId } = req.params;

    const [existing] = await db.query(
      'SELECT id FROM schools WHERE LOWER(school_id) = LOWER(?)', [schoolId]
    );

    res.json({ available: existing.length === 0 });

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;