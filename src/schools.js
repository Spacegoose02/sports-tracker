// Matching CFBD school names ("Texas A&M") to followed teams, which store
// ESPN names ("Texas A&M Aggies"). A follow matches a school when its name
// is the school plus a mascot, and the next word isn't part of a longer
// school name ("Texas" must not match "Texas State Bobcats"). Mirrors
// isMySchool in public/js/recruiting.js.

const SCHOOL_WORDS = /^(state|st\.?|tech|a&m|christian|southern|international|atlantic|poly|(\(.*\)))\b/i;

function matchesSchool(school, teamName) {
  if (!school || !teamName) return false;
  const s = String(school).toLowerCase();
  const name = String(teamName).toLowerCase();
  if (name === s) return true;
  if (!name.startsWith(`${s} `)) return false;
  return !SCHOOL_WORDS.test(name.slice(s.length + 1));
}

module.exports = { matchesSchool };
