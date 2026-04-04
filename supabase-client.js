import { createClient } from '@supabase/supabase-js';

// Configuration Supabase via Variables d'Environnement (Vite)
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    console.error("ERREUR CRITIQUE: supabase-client.js — Variables d'environnement manquantes.");
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
