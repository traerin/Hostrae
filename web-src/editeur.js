// Éditeur de code de l'explorateur (CodeMirror 6), assemblé en un seul fichier web/editeur.js à la construction.
// Chargé seulement à l'ouverture d'un fichier ; servi par Core, sans rien d'extérieur.
import { EditorView, basicSetup } from 'codemirror';
import { EditorState, Compartment } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { StreamLanguage } from '@codemirror/language';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { php } from '@codemirror/lang-php';
import { markdown } from '@codemirror/lang-markdown';
import { xml } from '@codemirror/lang-xml';
import { oneDark } from '@codemirror/theme-one-dark';
import { nginx } from '@codemirror/legacy-modes/mode/nginx';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { python } from '@codemirror/legacy-modes/mode/python';
import { sql } from '@codemirror/legacy-modes/mode/sql';

const ancien = (m) => () => StreamLanguage.define(m);
const LANGAGES = {
  html: html, htm: html, twig: html, tpl: html, vue: html, css: css, scss: css, less: css,
  js: javascript, mjs: javascript, cjs: javascript, jsx: () => javascript({ jsx: true }), ts: () => javascript({ typescript: true }),
  tsx: () => javascript({ jsx: true, typescript: true }), json: json, webmanifest: json, map: json,
  yml: yaml, yaml: yaml, php: php, md: markdown, markdown: markdown, xml: xml, svg: xml,
  conf: ancien(nginx), sh: ancien(shell), bash: ancien(shell), toml: ancien(toml), ini: ancien(properties), env: ancien(properties),
  properties: ancien(properties), htaccess: ancien(properties), py: ancien(python), sql: ancien(sql)
};
function langage(nom) {
  const bas = nom.toLowerCase();
  if (bas === 'dockerfile' || bas.endsWith('.dockerfile')) return StreamLanguage.define(dockerFile);
  if (bas.startsWith('.env')) return StreamLanguage.define(properties);
  if (bas === 'nginx.conf' || bas.endsWith('.conf')) return StreamLanguage.define(nginx);
  const ext = bas.includes('.') ? bas.split('.').pop() : '';
  const f = LANGAGES[ext];
  return f ? f() : [];
}

const sombre = () => document.documentElement.dataset.theme === 'sombre';
const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '13px' },
  '.cm-scroller': { fontFamily: 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace', lineHeight: '1.65' },
  '.cm-content': { padding: '10px 0' }
});

// creer(parent, { contenu, nom, lectureSeule, surChangement, surEnregistrer }) → { valeur, definir, focus, detruire }
function creer(parent, o) {
  const apparence = new Compartment();
  const vue = new EditorView({
    parent,
    state: EditorState.create({
      doc: o.contenu ?? '',
      extensions: [
        o.nonce ? EditorView.cspNonce.of(o.nonce) : [],
        EditorState.phrases.of(Object.fromEntries(Object.entries({ // textes de CodeMirror → clés de lang/<code>.json
          Find: 'editor.find',
          Replace: 'editor.replace',
          next: 'editor.next',
          previous: 'editor.previous',
          all: 'editor.all',
          'match case': 'editor.match_case',
          'by word': 'editor.by_word',
          regexp: 'editor.regexp',
          replace: 'editor.replace_2',
          'replace all': 'editor.replace_all',
          close: 'editor.close',
          'current match': 'editor.current_match',
          'replaced $ matches': 'editor.replaced_x_matches',
          'replaced match on line $': 'editor.replaced_match_on_line_x',
          'on line': 'editor.on_line',
          'Go to line': 'editor.go_to_line',
          go: 'editor.go',
          'Folded lines': 'editor.folded_lines',
          'Unfolded lines': 'editor.unfolded_lines',
          'Fold line': 'editor.fold_line',
          'Unfold line': 'editor.unfold_line',
          'Control character': 'editor.control_character'
        }).map(([texte, cle]) => [texte, window.LANGUE?.textes[cle] ?? texte]))),
        basicSetup, keymap.of([indentWithTab, { key: 'Mod-s', preventDefault: true, run: () => { if (o.surEnregistrer) o.surEnregistrer(); return true; } }]),
        langage(o.nom || ''), theme, apparence.of(sombre() ? oneDark : []),
        EditorState.readOnly.of(!!o.lectureSeule), EditorView.editable.of(!o.lectureSeule),
        EditorView.updateListener.of((u) => { if (u.docChanged && o.surChangement) o.surChangement(); }),
        EditorView.contentAttributes.of({ 'aria-label': (window.LANGUE?.textes['files.contents_of_x'] ?? '{0}').replace('{0}', o.nom || ''), spellcheck: 'false', autocapitalize: 'off' })
      ]
    })
  });
  // Changement de thème avec le bouton de la barre de menu : l'éditeur suit sans être rouvert.
  const surTheme = () => vue.dispatch({ effects: apparence.reconfigure(sombre() ? oneDark : []) });
  window.addEventListener('hostrae-theme', surTheme);
  return {
    valeur: () => vue.state.doc.toString(),
    definir: (t) => vue.dispatch({ changes: { from: 0, to: vue.state.doc.length, insert: t } }),
    focus: () => vue.focus(),
    detruire: () => { window.removeEventListener('hostrae-theme', surTheme); vue.destroy(); }
  };
}
window.HostraeEditeur = { creer };
