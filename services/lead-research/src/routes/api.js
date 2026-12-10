const express = require('express');
const router = express.Router();
const { researchCompanies, researchPeople } = require('../controllers/researchController');

// POST /api/research/companies
router.post('/research/companies', researchCompanies);

// POST /api/research/people
router.post('/research/people', researchPeople);

module.exports = router;
