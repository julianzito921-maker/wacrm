'use client';

import { use } from 'react';
import { AgenteEditor } from '@/components/agents/agente-editor';

export default function AgentePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <AgenteEditor id={id} />;
}
