import { spawn } from 'node:child_process';

const env = {
  ...process.env,
  ADMIN_EMAIL: 'admin@test.local',
  ADMIN_PASSWORD: 'AdminTest123!',
  NODE_ENV: 'development',
  MYMOCHIS_NO_WORKERS: '1'
};

const child = spawn('node', ['--watch', 'server.js'], {
  cwd: 'C:\\Users\\sebas\\Desktop\\proyectos\\mymochis',
  env,
  stdio: 'inherit'
});

child.on('error', (err) => {
  console.error('Failed to start server:', err);
});