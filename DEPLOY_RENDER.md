# Deploy to Render (free, fixed HTTPS URL)

1. Push this directory to a GitHub repository.
2. In Render, choose **New → Blueprint** and select the repository.
3. Render reads `render.yaml` and creates one free Node web service.
4. Set the secret `ACCESS_TOKEN` to the platform password.
5. After deployment, use the fixed `https://<service>.onrender.com` URL.

Notes:

- Free Render services sleep after inactivity. The URL remains fixed; the first
  request after sleep can take about one minute to wake the service.
- The cloud instance is Linux and listens on the `PORT` supplied by Render.
- `/healthz` is public for Render health checks. All platform pages and APIs
  remain protected by `ACCESS_TOKEN`; LAN-bypass logic does not apply in cloud.
- Runtime cache and stock datasets are rebuilt automatically after a cold start.
