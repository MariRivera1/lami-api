require("dotenv").config();
const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const { Pool } = require("pg");
const mongoose = require("mongoose");

const app = express();
app.use(cors());
app.use(express.json());

const pgPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("localhost")
    ? false
    : { rejectUnauthorized: false },
});

async function initPostgres() {
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS pacientes (
      id SERIAL PRIMARY KEY,
      nombre VARCHAR(120) NOT NULL,
      correo VARCHAR(160) UNIQUE NOT NULL,
      correo_hash VARCHAR(64) NOT NULL,
      protocolo_clinico VARCHAR(60) DEFAULT 'ansiedad',
      psicologo_codigo VARCHAR(30),
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

mongoose
  .connect(process.env.MONGODB_URI)
  .then(() => console.log("MongoDB conectado"))
  .catch((err) => console.error("Error MongoDB:", err));

const NotaSchema = new mongoose.Schema({
  pacienteId: { type: Number, required: true, index: true },
  psicologoId: { type: String, default: null },
  contenido: { type: String, required: true },
  contenidoHash: { type: String, required: true },
  etiquetas: [String],
  creadoEn: { type: Date, default: Date.now },
});

const Nota = mongoose.model("Nota", NotaSchema);

function generarHash(texto) {
  const salt = process.env.HASH_SALT || "lami-default-salt";
  return crypto
    .createHmac("sha256", salt)
    .update(String(texto))
    .digest("hex");
}

app.get("/health", async (req, res) => {
  res.json({
    ok: true,
    postgres: true,
    mongodb: mongoose.connection.readyState === 1,
  });
});

app.post("/api/pacientes", async (req, res) => {
  try {
    const {
      nombre,
      correo,
      protocoloClinico = "ansiedad",
      psicologoCodigo = null,
    } = req.body;
    if (!nombre || !correo) {
      return res
        .status(400)
        .json({ error: "nombre y correo son obligatorios" });
    }

    const correoNormalizado = correo.trim().toLowerCase();
    const correoHash = generarHash(correoNormalizado);

    const result = await pgPool.query(
      `INSERT INTO pacientes (nombre, correo, correo_hash, protocolo_clinico, psicologo_codigo)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, nombre, correo, correo_hash, protocolo_clinico, psicologo_codigo, creado_en`,
      [
        nombre.trim(),
        correoNormalizado,
        correoHash,
        protocoloClinico,
        psicologoCodigo,
      ],
    );

    return res.status(201).json({ paciente: result.rows[0] });
  } catch (error) {
    if (error.code === "23505") {
      return res
        .status(409)
        .json({ error: "El correo ya está registrado en PostgreSQL" });
    }
    console.error(error);
    return res
      .status(500)
      .json({ error: "Error al registrar paciente en PostgreSQL" });
  }
});

app.get("/api/pacientes", async (req, res) => {
  try {
    const result = await pgPool.query(
      "SELECT id, nombre, correo, protocolo_clinico, psicologo_codigo, creado_en FROM pacientes ORDER BY id DESC",
    );
    return res.json({ pacientes: result.rows });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Error al consultar pacientes" });
  }
});

app.post("/api/notas", async (req, res) => {
  try {
    const {
      pacienteId,
      psicologoId = null,
      contenido,
      etiquetas = [],
    } = req.body;
    if (!pacienteId || !contenido) {
      return res
        .status(400)
        .json({ error: "pacienteId y contenido son obligatorios" });
    }

    const contenidoHash = generarHash(contenido);
    const nota = await Nota.create({
      pacienteId: Number(pacienteId),
      psicologoId,
      contenido,
      contenidoHash,
      etiquetas,
    });

    return res.status(201).json({ nota });
  } catch (error) {
    console.error(error);
    return res
      .status(500)
      .json({ error: "Error al guardar nota en MongoDB" });
  }
});

app.get("/api/notas/:pacienteId", async (req, res) => {
  try {
    const pacienteId = Number(req.params.pacienteId);
    const notas = await Nota.find({ pacienteId }).sort({ creadoEn: -1 }).lean();

    const verificadas = notas.map((n) => ({
      ...n,
      integridadValida: generarHash(n.contenido) === n.contenidoHash,
    }));

    return res.json({ notas: verificadas });
  } catch (error) {
    console.error(error);
    return res
      .status(500)
      .json({ error: "Error al obtener notas de MongoDB" });
  }
});

const PORT = process.env.PORT || 4000;
initPostgres()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`API Lami corriendo en http://0.0.0.0:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Error inicializando PostgreSQL:", err);
  });