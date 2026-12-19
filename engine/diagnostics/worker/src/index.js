import { handle } from './app.js';
import form from './pages/form.html';
import admin from './pages/admin.html';
import login from './pages/login.html';
import home from './pages/home.html';
import styles from './pages/styles.html';
import shim from './pages/shim.html';
import logo from './pages/logo.html';

const pages = { form, admin, login, home, styles, shim, logo };

export default {
  fetch(request, env) { return handle(request, env, pages); }
};
