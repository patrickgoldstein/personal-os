import { defineConfig } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const e2eRoot = process.env.PERSONAL_OS_E2E_ROOT || mkdtempSync(join(tmpdir(), 'personal-os-e2e-'));
process.env.PERSONAL_OS_E2E_ROOT = e2eRoot;
const database = join(e2eRoot, 'academic.sqlite');
process.env.PERSONAL_OS_E2E_MODE_PATH = join(e2eRoot, 'workspace-mode.json');
process.env.PERSONAL_OS_E2E_DB_PATH = database;
const fitnessDir = join(e2eRoot, 'fitness');
const fitnessGoalsPath = join(e2eRoot, 'fitness-goals.json');
const calendarFixturePath = join(e2eRoot, 'calendar-fixture.json');
writeFileSync(
  calendarFixturePath,
  JSON.stringify({
    status: 'ok',
    source: 'fixture',
    calendars: [
      { name: 'Work', color: '#4d718f' },
      { name: 'Personal', color: '#587965' },
      { name: 'Holidays', color: '#916a37' },
    ],
    events: [
      {
        id: 'e2e-cal-allday-1',
        title: 'Winter Reading Day',
        day_offset: 0,
        all_day: true,
        calendar: 'Holidays',
      },
      {
        id: 'e2e-cal-past-1',
        title: 'Morning Standup',
        day_offset: 0,
        start_time: '08:30',
        end_time: '09:15',
        calendar: 'Work',
        location: 'Studio A',
      },
      {
        id: 'e2e-cal-next-1',
        title: 'Architecture Review',
        day_offset: 0,
        start_time: '11:30',
        end_time: '12:30',
        calendar: 'Work',
        location: 'Room 402',
      },
      {
        id: 'e2e-cal-pm-1',
        title: 'Evening Tempo Prep',
        day_offset: 0,
        start_time: '15:00',
        end_time: '16:00',
        calendar: 'Personal',
        location: 'River Trail',
      },
      {
        id: 'e2e-cal-up-1',
        title: 'Mentor Coffee Chat',
        day_offset: 1,
        start_time: '14:00',
        end_time: '15:00',
        calendar: 'Personal',
        location: 'Elm Cafe',
      },
      {
        id: 'e2e-cal-up-2',
        title: 'Linear Algebra Seminar',
        day_offset: 2,
        start_time: '09:30',
        end_time: '10:30',
        calendar: 'Work',
      },
    ],
  }),
  'utf-8',
);
const apiPort = process.env.E2E_API_PORT || '8000';
const webPort = process.env.E2E_WEB_PORT || '3000';
const pythonBin = process.env.E2E_PYTHON || 'python';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${webPort}`, trace: 'retain-on-failure' },
  webServer: [
    {
      command: `${pythonBin} -m uvicorn app:app --host 127.0.0.1 --port ${apiPort}`,
      cwd: '../backend',
      url: `http://127.0.0.1:${apiPort}/api/health`,
      env: {
        PERSONAL_OS_DB: database,
        PERSONAL_OS_BOOK_BLOBS_DIR: join(e2eRoot, 'book-blobs'),
        PERSONAL_OS_CONNECTED_ACCOUNTS_DIR: join(e2eRoot, 'investing-demo'),
        PERSONAL_OS_INVESTING_INBOX_DIR: join(e2eRoot, 'investing-inbox'),
        PERSONAL_OS_FITNESS_DIR: fitnessDir,
        PERSONAL_OS_FITNESS_GOALS_PATH: fitnessGoalsPath,
        PERSONAL_OS_CALENDAR_FIXTURE: calendarFixturePath,
        OPENAI_API_KEY: '',
      },
      reuseExistingServer: false,
    },
    {
      command: process.env.E2E_PRODUCTION ? 'npx vite preview' : 'npm run dev',
      url: `http://127.0.0.1:${webPort}`,
      env: { E2E_API_PORT: apiPort, E2E_WEB_PORT: webPort },
      reuseExistingServer: false,
    },
  ],
});
