// ARASAAC pictograms: Sergio Palao / Gobierno de Aragón, CC BY-NC-SA 4.0.
// Files are bundled locally; see public/pictograms/ATTRIBUTION.md.
const tile = (text, pictogram, category = 'noun') => ({ text, pictogram, category });

const isEnglish = (lang) => String(lang || '').trim().toLowerCase().startsWith('en');

export const AAC_VOCABULARY = {
  core: [
    tile('Yo', 6632, 'pronoun'), tile('Tú', 6625, 'pronoun'), tile('Nosotros', 7185, 'pronoun'),
    tile('Quiero', 5441, 'verb'), tile('Necesito', 37160, 'verb'), tile('Puedo', 35949, 'verb'),
    tile('Tengo', 32761, 'verb'), tile('Ir', 8142, 'verb'), tile('Hacer', 32751, 'verb'),
    tile('Ayuda', 4570, 'priority'), tile('Parar', 7196, 'priority'), tile('Me gusta', 7124, 'verb'),
    tile('Sí', 5584, 'social'), tile('No', 5526, 'social'), tile('Por favor', 8195, 'social'),
    tile('Gracias', 8129, 'social'), tile('Bien', 5397, 'adjective'), tile('Mal', 5504, 'adjective'),
    tile('Más', 3220, 'adjective'), tile('Nada', 29839, 'adjective'), tile('Aquí', 5382, 'adjective'),
    tile('Ahora', 32747, 'time'), tile('¿Qué?', 22620, 'question'), tile('¿Quién?', 9853, 'question'),
    tile('¿Dónde?', 7764, 'question'), tile('¿Cuándo?', 32874, 'question'), tile('¿Por qué?', 36719, 'question'),
  ],
  connectors: ['a', 'al', 'de', 'del', 'el', 'la', 'los', 'las', 'un', 'una', 'y', 'pero', 'porque', 'con', 'sin'].map(text => ({ text, connector: true, category: 'connector' })),
  social: [
    tile('No he terminado.', 24998, 'social'), tile('Eso no es lo que quería decir.', 5526, 'social'),
    tile('Háblame directamente.', 6517, 'social'), tile('Más despacio, por favor.', 4676, 'social'),
    tile('Quiero decir otra cosa.', 6517, 'social'),
    tile('Hola', 6522, 'social'), tile('Adiós', 6028, 'social'), tile('Estoy bien, gracias.', 5397, 'social'),
    tile('De nada.', 8129, 'social'), tile('De acuerdo.', 5584, 'social'), tile('No estoy de acuerdo.', 5526, 'social'),
    tile('No lo entiendo.', 11697, 'social'), tile('¿Puedes repetir, por favor?', 11752, 'social'),
    tile('Perdón.', 11625, 'social'), tile('Estoy pensando.', 8661, 'social'),
    tile('Tengo una pregunta.', 9847, 'social'), tile('Buena idea.', 6019, 'social'),
    tile('Me da igual.', 6517, 'social'), tile('Cuéntame más.', 6517, 'social'),
    tile('¿Cómo estás?', 6517, 'question'), tile('Hasta luego.', 6028, 'social'),
  ],
  needs: [
    tile('Espera un momento, por favor.', 8109, 'priority'), tile('Necesito ayuda.', 7171, 'priority'),
    tile('Habla más despacio, por favor.', 4676, 'priority'), tile('Necesito ir al baño.', 6929, 'priority'),
    tile('No me siento bien.', 5504, 'priority'), tile('Necesito descansar.', 3299, 'priority'),
    tile('Necesito espacio.', 7253, 'priority'), tile('Quiero irme.', 8142, 'priority'),
    tile('No me toques.', 11595, 'priority'), tile('Necesito silencio.', 5936, 'priority'),
    tile('Enciende la luz.', 32757, 'verb'), tile('Apaga la luz.', 11751, 'verb'),
    tile('Gracias por tu paciencia.', 27333, 'social'), tile('Uso este comunicador para hablar.', 6517, 'social'),
  ],
  people: [
    tile('Yo', 6632, 'pronoun'), tile('Tú', 6625, 'pronoun'), tile('Nosotros', 7185, 'pronoun'),
    tile('Mi madre', 31148), tile('Mi padre', 2497), tile('Mi familia', 38351),
    tile('Mi hermano', 2423), tile('Mi hermana', 2422), tile('Mi pareja', 38937),
    tile('Mi amigo', 25790), tile('El médico', 6561), tile('Mi profesor', 6556),
    tile('Mi cuidador', 7163), tile('Alguien', 34560),
  ],
  feelings: [
    tile('Estoy contento.', 35547, 'adjective'), tile('Estoy triste.', 35545, 'adjective'),
    tile('Estoy enfadado.', 35539, 'adjective'), tile('Tengo miedo.', 35535, 'adjective'),
    tile('Estoy nervioso.', 30391, 'adjective'), tile('Estoy tranquilo.', 31310, 'adjective'),
    tile('Estoy sorprendido.', 35529, 'adjective'), tile('Estoy aburrido.', 35531, 'adjective'),
    tile('Estoy preocupado.', 26985, 'adjective'), tile('Estoy emocionado.', 39090, 'adjective'),
    tile('Me siento solo.', 7253, 'adjective'), tile('Estoy cansado.', 2314, 'adjective'),
    tile('Me gusta.', 7124, 'verb'), tile('No me gusta.', 5526, 'verb'),
    tile('Estoy bien.', 5397, 'adjective'), tile('Estoy mal.', 5504, 'adjective'),
  ],
  actions: [
    tile('Ir', 8142, 'verb'), tile('Venir', 32669, 'verb'), tile('Hacer', 32751, 'verb'),
    tile('Jugar', 23392, 'verb'), tile('Mirar', 6564, 'verb'), tile('Escuchar', 6572, 'verb'),
    tile('Hablar', 6517, 'verb'), tile('Comprar', 8986, 'verb'), tile('Trabajar', 6624, 'verb'),
    tile('Estudiar', 6495, 'verb'), tile('Abrir', 24825, 'verb'), tile('Cerrar', 24976, 'verb'),
    tile('Dar', 28431, 'verb'), tile('Coger', 10148, 'verb'), tile('Esperar', 36914, 'verb'),
    tile('Elegir', 30510, 'verb'), tile('Cambiar', 37360, 'verb'), tile('Empezar', 5431, 'verb'),
    tile('Terminar', 28429, 'verb'), tile('Descansar', 3299, 'verb'),
  ],
  food: [
    tile('Agua', 2248), tile('Café', 2296), tile('Té', 29802), tile('Zumo', 11461),
    tile('Comida', 4610), tile('Fruta', 28339), tile('Comer', 2349, 'verb'), tile('Beber', 2276, 'verb'),
    tile('Tengo hambre.', 35559, 'adjective'), tile('Tengo sed.', 7273, 'adjective'),
    tile('Quiero más.', 3220, 'adjective'), tile('Ya he terminado.', 28429, 'verb'),
    tile('Está caliente.', 4583, 'adjective'), tile('Está frío.', 4652, 'adjective'),
    tile('Está bueno.', 5397, 'adjective'), tile('No me gusta.', 5526, 'adjective'),
  ],
  health: [
    tile('Tengo dolor.', 2367, 'priority'), tile('Me duele la cabeza.', 28651, 'adjective'),
    tile('Me duele el estómago.', 28765, 'adjective'), tile('Me duele la espalda.', 7775, 'adjective'),
    tile('Me duele un poco.', 5546, 'adjective'), tile('Me duele bastante.', 2367, 'adjective'),
    tile('Me duele mucho.', 5521, 'priority'), tile('Estoy cansado.', 2314, 'adjective'),
    tile('Estoy mareado.', 2464, 'adjective'), tile('Tengo frío.', 35557, 'adjective'),
    tile('Tengo calor.', 35561, 'adjective'), tile('Necesito mi medicina.', 8163),
    tile('Necesito un médico.', 2467, 'priority'), tile('Necesito tumbarme.', 8241, 'verb'),
    tile('Me cuesta respirar.', 34377, 'priority'), tile('Llama a emergencias.', 29167, 'priority'),
  ],
  care: [
    tile('Necesito ir al baño.', 6929, 'priority'), tile('Ducharme', 32426, 'verb'),
    tile('Lavarme', 34826, 'verb'), tile('Lavarme las manos', 2928, 'verb'),
    tile('Lavarme la cara', 2684, 'verb'), tile('Cepillarme los dientes', 2737, 'verb'),
    tile('Peinarme', 26947, 'verb'), tile('Vestirme', 6627, 'verb'),
    tile('Dormir', 6479, 'verb'), tile('Levantarme', 36073, 'verb'), tile('Sentarme', 6611, 'verb'),
    tile('Camiseta', 2309), tile('Pantalón', 2565), tile('Zapatos', 2775), tile('Chaqueta', 4872),
    tile('Poner', 32757, 'verb'), tile('Quitar', 11751, 'verb'),
  ],
  places: [
    tile('Casa', 2317), tile('Baño', 6929), tile('Dormitorio', 2304), tile('Cocina', 10752),
    tile('Salón', 6211), tile('Calle', 2299), tile('Parque', 2859), tile('Tienda', 35695),
    tile('Restaurante', 32408), tile('Colegio', 32446), tile('Trabajo', 16087), tile('Hospital', 6523),
    tile('Aquí', 5382, 'adjective'), tile('Ahí', 5375, 'adjective'),
    tile('Dentro', 5439, 'adjective'), tile('Fuera', 5475, 'adjective'),
  ],
  transport: [
    tile('Coche', 2339), tile('Autobús', 2262), tile('Tren', 2603), tile('Taxi', 2580),
    tile('Bicicleta', 6935), tile('Caminar', 8649, 'verb'), tile('Quiero ir.', 8142, 'verb'),
    tile('Quiero volver.', 32669, 'verb'), tile('Espera aquí.', 8109, 'verb'), tile('Vamos.', 8142, 'verb'),
    tile('A la izquierda.', 9203, 'adjective'), tile('A la derecha.', 4624, 'adjective'),
    tile('Está cerca.', 30383, 'adjective'), tile('Está lejos.', 30385, 'adjective'),
  ],
  time: [
    tile('Ahora', 32747, 'time'), tile('Hoy', 7131, 'time'), tile('Mañana', 7152, 'time'),
    tile('Ayer', 38279, 'time'), tile('Antes', 32745, 'time'), tile('Después', 32749, 'time'),
    tile('Por la mañana', 25704, 'time'), tile('Al mediodía', 32708, 'time'),
    tile('Por la tarde', 7268, 'time'), tile('Por la noche', 26997, 'time'),
    tile('Esta semana', 37732, 'time'), tile('¿A qué hora?', 7129, 'question'),
    tile('Pronto', 5306, 'time'), tile('Más tarde', 32749, 'time'),
  ],
  activities: [
    tile('Escuchar música', 24791, 'verb'), tile('Ver la televisión', 25498, 'verb'),
    tile('Leer', 7141, 'verb'), tile('Ver una película', 34320, 'verb'),
    tile('Hacer una foto', 7107, 'verb'), tile('Jugar al fútbol', 16743, 'verb'),
    tile('Dibujar', 8088, 'verb'), tile('Cantar', 6960, 'verb'), tile('Bailar', 35747, 'verb'),
    tile('Jugar a videojuegos', 21945, 'verb'), tile('Usar internet', 37366, 'verb'),
    tile('Ir al parque', 2859, 'verb'), tile('Pasear', 8649, 'verb'), tile('Cocinar', 2342, 'verb'),
  ],
  schoolWork: [
    tile('Colegio', 32446), tile('Trabajo', 16087), tile('Ordenador', 7190), tile('Teléfono', 26479),
    tile('Leer', 7141, 'verb'), tile('Escribir', 2380, 'verb'), tile('Estudiar', 6495, 'verb'),
    tile('Trabajar', 6624, 'verb'), tile('Enviar un mensaje', 37867, 'verb'), tile('Internet', 37366),
    tile('Batería', 5923), tile('Necesito ayuda.', 7171, 'priority'),
    tile('No lo entiendo.', 11697, 'social'), tile('He terminado.', 28429, 'verb'),
  ],
  describing: [
    tile('Grande', 4658, 'adjective'), tile('Pequeño', 34088, 'adjective'),
    tile('Rápido', 37850, 'adjective'), tile('Lento', 4676, 'adjective'),
    tile('Igual', 4667, 'adjective'), tile('Diferente', 4628, 'adjective'),
    tile('Fácil', 4645, 'adjective'), tile('Difícil', 4629, 'adjective'),
    tile('Mucho', 7168, 'adjective'), tile('Poco', 7209, 'adjective'),
    tile('Todo', 5596, 'adjective'), tile('Nada', 29839, 'adjective'),
    tile('Dentro', 5439, 'adjective'), tile('Fuera', 5475, 'adjective'),
    tile('Con', 7064, 'adjective'), tile('Sin', 7813, 'adjective'),
  ],
};

export const AAC_VOCABULARY_EN = {
  core: [
    tile('I', 6632, 'pronoun'), tile('You', 6625, 'pronoun'), tile('We', 7185, 'pronoun'),
    tile('Want', 5441, 'verb'), tile('Need', 37160, 'verb'), tile('Can', 35949, 'verb'),
    tile('Have', 32761, 'verb'), tile('Go', 8142, 'verb'), tile('Do', 32751, 'verb'),
    tile('Help', 4570, 'priority'), tile('Stop', 7196, 'priority'), tile('I like', 7124, 'verb'),
    tile('Yes', 5584, 'social'), tile('No', 5526, 'social'), tile('Please', 8195, 'social'),
    tile('Thank you', 8129, 'social'), tile('Good', 5397, 'adjective'), tile('Bad', 5504, 'adjective'),
    tile('More', 3220, 'adjective'), tile('Nothing', 29839, 'adjective'), tile('Here', 5382, 'adjective'),
    tile('Now', 32747, 'time'), tile('What?', 22620, 'question'), tile('Who?', 9853, 'question'),
    tile('Where?', 7764, 'question'), tile('When?', 32874, 'question'), tile('Why?', 36719, 'question'),
  ],
  connectors: ['to', 'the', 'of', 'a', 'an', 'and', 'but', 'because', 'with', 'without', 'in', 'on', 'at', 'for', 'my'].map(text => ({ text, connector: true, category: 'connector' })),
  social: [
    tile("I'm not finished.", 24998, 'social'), tile("That's not what I meant.", 5526, 'social'),
    tile('Please talk directly to me.', 6517, 'social'), tile('Slower, please.', 4676, 'social'),
    tile('I want to say something else.', 6517, 'social'),
    tile('Hello', 6522, 'social'), tile('Goodbye', 6028, 'social'), tile("I'm doing well, thank you.", 5397, 'social'),
    tile("You're welcome.", 8129, 'social'), tile('I agree.', 5584, 'social'), tile("I don't agree.", 5526, 'social'),
    tile("I don't understand.", 11697, 'social'), tile('Could you repeat that, please?', 11752, 'social'),
    tile('Sorry.', 11625, 'social'), tile("I'm thinking.", 8661, 'social'),
    tile('I have a question.', 9847, 'social'), tile('Good idea.', 6019, 'social'),
    tile("I don't mind.", 6517, 'social'), tile('Tell me more.', 6517, 'social'),
    tile('How are you?', 6517, 'question'), tile('See you later.', 6028, 'social'),
  ],
  needs: [
    tile('Wait a moment, please.', 8109, 'priority'), tile('I need help.', 7171, 'priority'),
    tile('Please speak more slowly.', 4676, 'priority'), tile('I need to go to the bathroom.', 6929, 'priority'),
    tile("I don't feel well.", 5504, 'priority'), tile('I need to rest.', 3299, 'priority'),
    tile('I need some space.', 7253, 'priority'), tile('I want to leave.', 8142, 'priority'),
    tile("Please don't touch me.", 11595, 'priority'), tile('I need quiet.', 5936, 'priority'),
    tile('Turn on the light.', 32757, 'verb'), tile('Turn off the light.', 11751, 'verb'),
    tile('Thank you for your patience.', 27333, 'social'), tile('I use this communicator to speak.', 6517, 'social'),
  ],
  people: [
    tile('I', 6632, 'pronoun'), tile('You', 6625, 'pronoun'), tile('We', 7185, 'pronoun'),
    tile('My mother', 31148), tile('My father', 2497), tile('My family', 38351),
    tile('My brother', 2423), tile('My sister', 2422), tile('My partner', 38937),
    tile('My friend', 25790), tile('The doctor', 6561), tile('My teacher', 6556),
    tile('My caregiver', 7163), tile('Someone', 34560),
  ],
  feelings: [
    tile("I'm happy.", 35547, 'adjective'), tile("I'm sad.", 35545, 'adjective'),
    tile("I'm angry.", 35539, 'adjective'), tile("I'm scared.", 35535, 'adjective'),
    tile("I'm nervous.", 30391, 'adjective'), tile("I'm calm.", 31310, 'adjective'),
    tile("I'm surprised.", 35529, 'adjective'), tile("I'm bored.", 35531, 'adjective'),
    tile("I'm worried.", 26985, 'adjective'), tile("I'm excited.", 39090, 'adjective'),
    tile('I feel lonely.', 7253, 'adjective'), tile("I'm tired.", 2314, 'adjective'),
    tile('I like it.', 7124, 'verb'), tile("I don't like it.", 5526, 'verb'),
    tile("I'm fine.", 5397, 'adjective'), tile("I feel bad.", 5504, 'adjective'),
  ],
  actions: [
    tile('Go', 8142, 'verb'), tile('Come', 32669, 'verb'), tile('Do', 32751, 'verb'),
    tile('Play', 23392, 'verb'), tile('Look', 6564, 'verb'), tile('Listen', 6572, 'verb'),
    tile('Talk', 6517, 'verb'), tile('Buy', 8986, 'verb'), tile('Work', 6624, 'verb'),
    tile('Study', 6495, 'verb'), tile('Open', 24825, 'verb'), tile('Close', 24976, 'verb'),
    tile('Give', 28431, 'verb'), tile('Take', 10148, 'verb'), tile('Wait', 36914, 'verb'),
    tile('Choose', 30510, 'verb'), tile('Change', 37360, 'verb'), tile('Start', 5431, 'verb'),
    tile('Finish', 28429, 'verb'), tile('Rest', 3299, 'verb'),
  ],
  food: [
    tile('Water', 2248), tile('Coffee', 2296), tile('Tea', 29802), tile('Juice', 11461),
    tile('Food', 4610), tile('Fruit', 28339), tile('Eat', 2349, 'verb'), tile('Drink', 2276, 'verb'),
    tile("I'm hungry.", 35559, 'adjective'), tile("I'm thirsty.", 7273, 'adjective'),
    tile('I want more.', 3220, 'adjective'), tile("I'm finished.", 28429, 'verb'),
    tile("It's hot.", 4583, 'adjective'), tile("It's cold.", 4652, 'adjective'),
    tile("It's delicious.", 5397, 'adjective'), tile("I don't like it.", 5526, 'adjective'),
  ],
  health: [
    tile('I am in pain.', 2367, 'priority'), tile('I have a headache.', 28651, 'adjective'),
    tile('My stomach hurts.', 28765, 'adjective'), tile('My back hurts.', 7775, 'adjective'),
    tile('It hurts a little.', 5546, 'adjective'), tile('It hurts quite a bit.', 2367, 'adjective'),
    tile('It hurts a lot.', 5521, 'priority'), tile("I'm tired.", 2314, 'adjective'),
    tile("I'm dizzy.", 2464, 'adjective'), tile("I'm cold.", 35557, 'adjective'),
    tile("I'm hot.", 35561, 'adjective'), tile('I need my medicine.', 8163),
    tile('I need a doctor.', 2467, 'priority'), tile('I need to lie down.', 8241, 'verb'),
    tile("It's hard to breathe.", 34377, 'priority'), tile('Call emergency services.', 29167, 'priority'),
  ],
  care: [
    tile('I need to go to the bathroom.', 6929, 'priority'), tile('Take a shower', 32426, 'verb'),
    tile('Wash up', 34826, 'verb'), tile('Wash my hands', 2928, 'verb'),
    tile('Wash my face', 2684, 'verb'), tile('Brush my teeth', 2737, 'verb'),
    tile('Comb my hair', 26947, 'verb'), tile('Get dressed', 6627, 'verb'),
    tile('Sleep', 6479, 'verb'), tile('Get up', 36073, 'verb'), tile('Sit down', 6611, 'verb'),
    tile('T-shirt', 2309), tile('Pants', 2565), tile('Shoes', 2775), tile('Jacket', 4872),
    tile('Put on', 32757, 'verb'), tile('Take off', 11751, 'verb'),
  ],
  places: [
    tile('Home', 2317), tile('Bathroom', 6929), tile('Bedroom', 2304), tile('Kitchen', 10752),
    tile('Living room', 6211), tile('Street', 2299), tile('Park', 2859), tile('Store', 35695),
    tile('Restaurant', 32408), tile('School', 32446), tile('Work', 16087), tile('Hospital', 6523),
    tile('Here', 5382, 'adjective'), tile('There', 5375, 'adjective'),
    tile('Inside', 5439, 'adjective'), tile('Outside', 5475, 'adjective'),
  ],
  transport: [
    tile('Car', 2339), tile('Bus', 2262), tile('Train', 2603), tile('Taxi', 2580),
    tile('Bicycle', 6935), tile('Walk', 8649, 'verb'), tile('I want to go.', 8142, 'verb'),
    tile('I want to go back.', 32669, 'verb'), tile('Wait here.', 8109, 'verb'), tile("Let's go.", 8142, 'verb'),
    tile('To the left.', 9203, 'adjective'), tile('To the right.', 4624, 'adjective'),
    tile("It's close.", 30383, 'adjective'), tile("It's far.", 30385, 'adjective'),
  ],
  time: [
    tile('Now', 32747, 'time'), tile('Today', 7131, 'time'), tile('Tomorrow', 7152, 'time'),
    tile('Yesterday', 38279, 'time'), tile('Before', 32745, 'time'), tile('After', 32749, 'time'),
    tile('In the morning', 25704, 'time'), tile('At noon', 32708, 'time'),
    tile('In the afternoon', 7268, 'time'), tile('At night', 26997, 'time'),
    tile('This week', 37732, 'time'), tile('What time?', 7129, 'question'),
    tile('Soon', 5306, 'time'), tile('Later', 32749, 'time'),
  ],
  activities: [
    tile('Listen to music', 24791, 'verb'), tile('Watch TV', 25498, 'verb'),
    tile('Read', 7141, 'verb'), tile('Watch a movie', 34320, 'verb'),
    tile('Take a photo', 7107, 'verb'), tile('Play soccer', 16743, 'verb'),
    tile('Draw', 8088, 'verb'), tile('Sing', 6960, 'verb'), tile('Dance', 35747, 'verb'),
    tile('Play video games', 21945, 'verb'), tile('Use the internet', 37366, 'verb'),
    tile('Go to the park', 2859, 'verb'), tile('Go for a walk', 8649, 'verb'), tile('Cook', 2342, 'verb'),
  ],
  schoolWork: [
    tile('School', 32446), tile('Work', 16087), tile('Computer', 7190), tile('Phone', 26479),
    tile('Read', 7141, 'verb'), tile('Write', 2380, 'verb'), tile('Study', 6495, 'verb'),
    tile('Work', 6624, 'verb'), tile('Send a message', 37867, 'verb'), tile('Internet', 37366),
    tile('Battery', 5923), tile('I need help.', 7171, 'priority'),
    tile("I don't understand.", 11697, 'social'), tile("I'm finished.", 28429, 'verb'),
  ],
  describing: [
    tile('Big', 4658, 'adjective'), tile('Small', 34088, 'adjective'),
    tile('Fast', 37850, 'adjective'), tile('Slow', 4676, 'adjective'),
    tile('Same', 4667, 'adjective'), tile('Different', 4628, 'adjective'),
    tile('Easy', 4645, 'adjective'), tile('Hard', 4629, 'adjective'),
    tile('A lot', 7168, 'adjective'), tile('A little', 7209, 'adjective'),
    tile('Everything', 5596, 'adjective'), tile('Nothing', 29839, 'adjective'),
    tile('Inside', 5439, 'adjective'), tile('Outside', 5475, 'adjective'),
    tile('With', 7064, 'adjective'), tile('Without', 7813, 'adjective'),
  ],
};

export const BOARD_CATEGORIES = [
  { id: 'connectors', label: 'Unir palabras', pictogram: 7064, category: 'connector' },
  { id: 'social', label: 'Conversar', pictogram: 6517, category: 'social' },
  { id: 'needs', label: 'Necesidades', pictogram: 4570, category: 'priority' },
  { id: 'people', label: 'Personas', pictogram: 38351, category: 'pronoun' },
  { id: 'feelings', label: 'Emociones', pictogram: 35547, category: 'adjective' },
  { id: 'actions', label: 'Acciones', pictogram: 32751, category: 'verb' },
  { id: 'food', label: 'Comer y beber', pictogram: 4610, category: 'noun' },
  { id: 'health', label: 'Salud y dolor', pictogram: 2367, category: 'priority' },
  { id: 'care', label: 'Cuidado personal', pictogram: 32426, category: 'verb' },
  { id: 'places', label: 'Lugares', pictogram: 2317, category: 'noun' },
  { id: 'transport', label: 'Transporte', pictogram: 2339, category: 'noun' },
  { id: 'time', label: 'Tiempo', pictogram: 7131, category: 'time' },
  { id: 'activities', label: 'Ocio y actividades', pictogram: 23392, category: 'verb' },
  { id: 'schoolWork', label: 'Colegio y trabajo', pictogram: 7190, category: 'noun' },
  { id: 'describing', label: 'Describir', pictogram: 4667, category: 'adjective' },
  { id: 'saved', label: 'Mis frases', pictogram: 9837, category: 'social' },
];

export const BOARD_CATEGORIES_EN = [
  { id: 'connectors', label: 'Connectors', pictogram: 7064, category: 'connector' },
  { id: 'social', label: 'Chat & Social', pictogram: 6517, category: 'social' },
  { id: 'needs', label: 'Needs', pictogram: 4570, category: 'priority' },
  { id: 'people', label: 'People', pictogram: 38351, category: 'pronoun' },
  { id: 'feelings', label: 'Feelings', pictogram: 35547, category: 'adjective' },
  { id: 'actions', label: 'Actions', pictogram: 32751, category: 'verb' },
  { id: 'food', label: 'Food & Drink', pictogram: 4610, category: 'noun' },
  { id: 'health', label: 'Health & Pain', pictogram: 2367, category: 'priority' },
  { id: 'care', label: 'Personal Care', pictogram: 32426, category: 'verb' },
  { id: 'places', label: 'Places', pictogram: 2317, category: 'noun' },
  { id: 'transport', label: 'Transport', pictogram: 2339, category: 'noun' },
  { id: 'time', label: 'Time', pictogram: 7131, category: 'time' },
  { id: 'activities', label: 'Leisure & Fun', pictogram: 23392, category: 'verb' },
  { id: 'schoolWork', label: 'School & Work', pictogram: 7190, category: 'noun' },
  { id: 'describing', label: 'Describing', pictogram: 4667, category: 'adjective' },
  { id: 'saved', label: 'My Phrases', pictogram: 9837, category: 'social' },
];

export const QUICK_PHRASES = [
  tile('Necesito ayuda.', 7171, 'priority'), tile('Sí', 5584, 'social'),
  tile('No', 5526, 'social'), tile('Un momento, por favor.', 8109, 'social'),
];

export const QUICK_PHRASES_EN = [
  tile('I need help.', 7171, 'priority'), tile('Yes', 5584, 'social'),
  tile('No', 5526, 'social'), tile('One moment, please.', 8109, 'social'),
];

export const CORE_STRIP = ['Yo', 'Quiero', 'Necesito', 'No', 'Más', 'Por favor']
  .map(text => AAC_VOCABULARY.core.find(item => item.text === text));

export const CORE_STRIP_EN = ['I', 'Want', 'Need', 'No', 'More', 'Please']
  .map(text => AAC_VOCABULARY_EN.core.find(item => item.text === text));

export function getVocabulary(lang = 'es') {
  return isEnglish(lang) ? AAC_VOCABULARY_EN : AAC_VOCABULARY;
}

export function getBoardCategories(lang = 'es') {
  return isEnglish(lang) ? BOARD_CATEGORIES_EN : BOARD_CATEGORIES;
}

export function getQuickPhrases(lang = 'es') {
  return isEnglish(lang) ? QUICK_PHRASES_EN : QUICK_PHRASES;
}

export function getCoreStrip(lang = 'es') {
  return isEnglish(lang) ? CORE_STRIP_EN : CORE_STRIP;
}

export function isDefaultQuickPhrases(list) {
  if (!Array.isArray(list)) return false;
  const matches = (defaults) => (
    list.length === defaults.length &&
    list.every((item, idx) => item?.text === defaults[idx].text)
  );
  return matches(QUICK_PHRASES) || matches(QUICK_PHRASES_EN);
}

export function pictogramPath(id) { return './pictograms/' + (id || 9837) + '.png'; }

export const TOPIC_KEYWORD_MAP = {
  mercado: 35695, tienda: 35695, compra: 8986, compras: 8986, comprar: 8986,
  comida: 4610, queso: 4610, cena: 4610, almuerzo: 4610, desayuno: 4610, fruta: 28339,
  restaurante: 32408, bar: 32408, cafe: 2296, bebida: 2276, agua: 2248,
  cine: 34320, pelicula: 34320, peliculas: 34320, serie: 25498, television: 25498,
  musica: 24791, cancion: 6960, concierto: 24791,
  medico: 6561, hospital: 6523, salud: 2367, medicina: 8163, pastilla: 8163, dolor: 2367,
  familia: 38351, amigo: 25790, amigos: 25790, amiga: 25790, hermano: 2423, hermana: 2422,
  padre: 2497, madre: 31148, hijo: 34560, hija: 34560,
  casa: 2317, hogar: 2317, habitacion: 2304, cocina: 10752, salon: 6211,
  trabajo: 16087, oficina: 16087, empleo: 16087,
  colegio: 32446, escuela: 32446, estudios: 6495, clase: 32446, universidad: 32446,
  parque: 2859, paseo: 8649, calle: 2299,
  viaje: 2339, coche: 2339, auto: 2339, tren: 2603, autobus: 2262, vuelo: 2339, avion: 2339, bici: 6935, bicicleta: 6935,
  tiempo: 7131, hora: 7129, horario: 7129, dia: 7131, semana: 37732,
  dinero: 8986, precio: 8986, pago: 8986,
  deporte: 16743, futbol: 16743, partido: 16743, juego: 23392, videojuego: 21945, videojuegos: 21945,
  ordenador: 7190, telefono: 26479, movil: 26479, internet: 37366, mensaje: 37867,
  bano: 6929, ducha: 32426, dormir: 6479, descanso: 3299, ropa: 2309,
};

export const TOPIC_KEYWORD_MAP_EN = {
  market: 35695, store: 35695, shop: 35695, shopping: 8986, buy: 8986,
  food: 4610, cheese: 4610, dinner: 4610, lunch: 4610, breakfast: 4610, fruit: 28339,
  restaurant: 32408, bar: 32408, coffee: 2296, tea: 29802, drink: 2276, water: 2248, juice: 11461,
  cinema: 34320, movie: 34320, movies: 34320, film: 34320, show: 25498, tv: 25498, television: 25498,
  music: 24791, song: 6960, concert: 24791,
  doctor: 6561, hospital: 6523, health: 2367, medicine: 8163, medication: 8163, pill: 8163, pain: 2367,
  family: 38351, friend: 25790, friends: 25790, brother: 2423, sister: 2422,
  father: 2497, dad: 2497, mother: 31148, mom: 31148, child: 34560, kids: 34560,
  home: 2317, house: 2317, room: 2304, bedroom: 2304, kitchen: 10752,
  work: 16087, office: 16087, job: 16087,
  school: 32446, study: 6495, studies: 6495, class: 32446, college: 32446, university: 32446,
  park: 2859, walk: 8649, street: 2299,
  trip: 2339, travel: 2339, car: 2339, train: 2603, bus: 2262, flight: 2339, plane: 2339, bike: 6935, bicycle: 6935,
  time: 7131, schedule: 7129, day: 7131, week: 37732, weather: 7131,
  money: 8986, price: 8986, payment: 8986,
  sport: 16743, sports: 16743, soccer: 16743, football: 16743, game: 23392, games: 23392, videogames: 21945,
  computer: 7190, laptop: 7190, phone: 26479, mobile: 26479, internet: 37366, message: 37867,
  bathroom: 6929, shower: 32426, sleep: 6479, rest: 3299, clothes: 2309,
};

export function getTopicKeywordMap(lang = 'es') {
  return isEnglish(lang) ? TOPIC_KEYWORD_MAP_EN : TOPIC_KEYWORD_MAP;
}

export function findTopicPictogram(topic, lang = 'es') {
  if (!topic || typeof topic !== 'string') return 6517;
  const clean = topic.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!clean) return 6517;
  const primaryMap = isEnglish(lang) ? TOPIC_KEYWORD_MAP_EN : TOPIC_KEYWORD_MAP;
  const secondaryMap = isEnglish(lang) ? TOPIC_KEYWORD_MAP : TOPIC_KEYWORD_MAP_EN;
  if (primaryMap[clean]) return primaryMap[clean];
  if (secondaryMap[clean]) return secondaryMap[clean];
  const words = clean.split(/[\s,.-]+/).filter(Boolean);
  for (const w of words) {
    if (primaryMap[w]) return primaryMap[w];
    if (secondaryMap[w]) return secondaryMap[w];
  }
  const vocabularies = isEnglish(lang)
    ? [AAC_VOCABULARY_EN, AAC_VOCABULARY]
    : [AAC_VOCABULARY, AAC_VOCABULARY_EN];
  for (const vocab of vocabularies) {
    for (const category of Object.values(vocab)) {
      const found = category.find(t => {
        if (!t.pictogram || !t.text) return false;
        const tNorm = t.text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        return words.includes(tNorm) || clean === tNorm;
      });
      if (found) return found.pictogram;
    }
  }
  return 6517;
}
