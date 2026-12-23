require('dotenv').config();

const { createApp } = require('./src/app');
const alerts = require('./src/alerts');
const recruitingTracker = require('./src/recruiting-tracker');

const PORT = process.env.PORT || 3000;
const app = createApp();

app.listen(PORT, () => {
  console.log(`CFB tracker listening on port ${PORT}`);
  // Push alerts when followed teams' games start and end.
  if (process.env.GAME_ALERTS !== 'false') alerts.start();
  // Scrappy's daily recap, for accounts that turned it on.
  if (process.env.DAILY_RECAP !== 'false') app.locals.recapper.start();
  // Nightly copy of the database into DATA_DIR/backups (src/backup.js).
  require('./src/backup').start();
  // Commitments and portal moves (needs CFBD_API_KEY; quiet without one).
  // Followers who turned on recruiting alerts hear about each move.
  // Head coaching changes: ESPN rosters and coaching headlines.
  if (process.env.COACHING_TRACKER !== 'false') require('./src/coaching').start();
  if (process.env.RECRUITING_TRACKER !== 'false') {
    recruitingTracker.start({ onMoves: process.env.GAME_ALERTS !== 'false' ? alerts.recruitingAlerts : undefined });
  }
});
