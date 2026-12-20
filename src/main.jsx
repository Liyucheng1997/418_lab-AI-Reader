import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/app.css'
import './styles/reader.css'
import './styles/mindmap.css'
import './styles/design.css'
import './styles/assistant.css'
import App from './App.jsx'

createRoot(document.getElementById('app')).render(<App />)
