# Night Watch

Starter project structure for the Night Watch service.

## Stack
- Node.js + Express
- PostgreSQL (`pg`)
- Jest + Supertest for automated tests
- dotenv for environment configuration

## Requirements
- Node.js (LTS recommended)
- PostgreSQL installed and running locally
- npm

## Setup
1. Copy `.env.example` to `.env`.
2. Update `DATABASE_URL` with your local PostgreSQL username, password, and database.
3. Create a PostgreSQL database named `night_watch`.
4. Install dependencies:

   ```bash
   npm install
   ```

5. Start development server (after the application entry points are implemented):

   ```bash
   npm run dev
   ```

6. Run tests:

   ```bash
   npm test
   ```

## Project status
This ZIP contains the planned folder structure and starter configuration only.
The business logic, API endpoints, database schema, migrations, and tests are intentionally not implemented yet.
We will implement them against the official Night Watch problem statement and rule-language specification.
